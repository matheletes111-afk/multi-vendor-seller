import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { notifyFoodOrderConfirmed } from "@/lib/notifications"
import { validateCoupon } from "@/lib/coupons"
import { isSellerSubscriptionActive } from "@/lib/subscriptions"
import { PlanType } from "@prisma/client"
import { AFRIMONEY_POLLING_CONFIG, buildAfriMoneyExternalRef, getAfriMoneyConfig, initiateAfriMoneyPushUssd } from "@/lib/afrimoney"
import { reconcileFoodOrderPayment } from "@/lib/afrimoney-reconcile"
import { createFlotPaymentLink, normalizeFlotPaymentType } from "@/lib/flot"
import { buildOrangeMoneyOrderId, buildOrangeMoneyUrls, createOrangeMoneyWebPayment, getOrangeMoneyConfig } from "@/lib/orangemoney"
import { logPaymentEvent } from "@/lib/payment-logger"

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session || !session.user || session.user.role !== "CUSTOMER") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const page = parseInt(searchParams.get("page") || "1")
    const perPage = parseInt(searchParams.get("perPage") || "10")
    const q = searchParams.get("q") || ""
    const status = searchParams.get("status") || ""

    const skip = (page - 1) * perPage
    const take = perPage

    const baseWhere: any = { customerId: session.user.id }

    if (status && status !== "ALL") {
      baseWhere.status = status
    }

    if (q) {
      baseWhere.OR = [
        { orderNumber: { contains: q, mode: "insensitive" } },
        {
          restaurantSeller: {
            businessInfo: {
              businessName: { contains: q, mode: "insensitive" }
            }
          }
        }
      ]
    }

    const [orders, totalCount] = await Promise.all([
      prisma.foodOrder.findMany({
        where: baseWhere,
        skip,
        take,
        orderBy: { createdAt: "desc" },
        include: {
          restaurantSeller: {
            include: {
              businessInfo: {
                select: {
                  businessName: true
                }
              },
              user: {
                select: {
                  name: true
                }
              }
            }
          }
        }
      }),
      prisma.foodOrder.count({ where: baseWhere })
    ])

    const totalPages = Math.ceil(totalCount / perPage) || 1

    const formatted = orders.map(o => ({
      id: o.id,
      orderNumber: o.orderNumber,
      totalAmount: o.totalAmount,
      subtotal: o.subtotal,
      deliveryFee: o.deliveryFee,
      couponCode: o.couponCode,
      couponDiscount: o.couponDiscount,
      paymentMethod: o.paymentMethod ?? "COD",
      paymentStatus: o.paymentStatus,
      afriTxnId: o.afriTxnId,
      flotOrderId: o.flotOrderId,
      omOrderId: o.omOrderId,
      omTxnId: o.omTxnId,
      paidAt: o.paidAt,
      status: o.status,
      createdAt: o.createdAt,
      restaurantName: o.restaurantSeller.businessInfo?.businessName || o.restaurantSeller.user.name || "Restaurant"
    }))

    return NextResponse.json({
      success: true,
      data: formatted,
      pagination: {
        totalCount,
        totalPages,
        page,
        perPage
      }
    })
  } catch (error) {
    console.error("Web get customer food orders error:", error)
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    if (!session || !session.user || session.user.role !== "CUSTOMER") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json()
    const {
      restaurantSellerId,
      items, // Array of { foodItemId, quantity }
      deliveryFullName,
      deliveryPhone,
      deliveryAddressLine1,
      deliveryAddressLine2,
      deliveryCity,
      deliveryState,
      deliveryPostalCode,
      deliveryCountry,
      couponCode,
      paymentMethod,
      payerMsisdn,
      flotPaymentType: rawFlotPaymentType,
      paymentType: rawPaymentType,
    } = body

    const requestedPaymentMethod =
      paymentMethod === "AFRIMONEY"
        ? "AFRIMONEY"
        : paymentMethod === "ORANGE_MONEY"
        ? "ORANGE_MONEY"
        : paymentMethod === "FLOAT"
        ? "FLOAT"
        : "COD"
    const flotPaymentType = normalizeFlotPaymentType(rawFlotPaymentType ?? rawPaymentType, "card")
    const payerPhone = typeof payerMsisdn === "string" ? payerMsisdn.trim() : ""

    if (requestedPaymentMethod === "AFRIMONEY" && !payerPhone && !(couponCode && String(couponCode).trim())) {
      return NextResponse.json({ success: false, error: "AfriMoney phone number (payerMsisdn) is required for AfriMoney payment" }, { status: 400 })
    }

    if (!restaurantSellerId || !items || !Array.isArray(items) || items.length === 0 || !deliveryFullName || !deliveryPhone || !deliveryAddressLine1 || !deliveryCity || !deliveryState || !deliveryPostalCode || !deliveryCountry) {
      return NextResponse.json({ success: false, error: "Missing required order checkout details" }, { status: 400 })
    }

    const seller = await prisma.restaurantSeller.findFirst({
      where: { id: restaurantSellerId, isApproved: true }
    })
    if (!seller) {
      return NextResponse.json({ success: false, error: "Restaurant seller not found or inactive" }, { status: 404 })
    }

    const isSubActive = await isSellerSubscriptionActive(PlanType.RESTAURANT, restaurantSellerId)
    if (!isSubActive) {
      return NextResponse.json({ success: false, error: "This restaurant is currently not accepting new orders because its subscription has expired." }, { status: 400 })
    }

    const result = await prisma.$transaction(async (tx) => {
      let subtotalAmount = 0
      const orderItemsToCreate = []
      const couponItemsForValidation = []

      for (const item of items) {
        const food = await tx.foodItem.findFirst({
          where: { id: item.foodItemId, restaurantSellerId, isDeleted: false, isActive: true }
        })
        if (!food) {
          throw new Error(`Food item ${item.foodItemId} not found or inactive`)
        }

        const quantity = parseInt(String(item.quantity))
        if (isNaN(quantity) || quantity <= 0) {
          throw new Error("Quantity must be a positive integer")
        }

        const price = Math.max(0, food.price - (food.discount || 0))
        const subtotal = price * quantity
        subtotalAmount += subtotal

        orderItemsToCreate.push({
          foodItemId: food.id,
          quantity,
          price,
          subtotal
        })

        couponItemsForValidation.push({
          foodItemId: food.id,
          price,
          quantity
        })
      }

      // Validate coupon if provided
      let couponId = null
      let couponCodeDb = null
      let couponDiscount = 0
      if (couponCode) {
        const validationResult = await validateCoupon({
          code: couponCode.trim().toUpperCase(),
          type: "FOOD",
          subtotal: subtotalAmount,
          items: couponItemsForValidation,
          userId: session.user.id
        })

        if (!validationResult.valid) {
          throw new Error(validationResult.error)
        }
        couponId = validationResult.coupon?.id || null
        couponCodeDb = validationResult.coupon?.code || null
        couponDiscount = validationResult.discountAmount || 0
      }

      const finalAmount = Math.max(0, subtotalAmount - couponDiscount)

      if (requestedPaymentMethod === "AFRIMONEY" && finalAmount > 0 && !payerPhone) {
        throw new Error("AfriMoney phone number (payerMsisdn) is required for AfriMoney payment")
      }

      const now = new Date()
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, "")
      const randomStr = Math.floor(1000 + Math.random() * 9000).toString()
      const orderNumber = `F-${dateStr}-${randomStr}`

      const globalSetting = await tx.globalSetting.findFirst().catch(() => null)
      const defaultRate = globalSetting?.restaurantBaseCommission ?? 10.0
      const commRate = typeof seller.commissionRate === "number" ? seller.commissionRate : defaultRate
      const commAmount = Number(((subtotalAmount * commRate) / 100).toFixed(2))
      const sellerNetPayout = Math.max(0, Number((subtotalAmount - commAmount).toFixed(2)))

      const order = await tx.foodOrder.create({
        data: {
          orderNumber,
          customerId: session.user.id,
          restaurantSellerId,
          subtotal: subtotalAmount,
          deliveryFee: 0,
          commissionRate: commRate,
          commissionAmount: commAmount,
          sellerNetPayout,
          paymentMethod: requestedPaymentMethod,
          paymentStatus: "PENDING",
          settlementStatus:
            requestedPaymentMethod === "AFRIMONEY" ||
            requestedPaymentMethod === "FLOAT" ||
            requestedPaymentMethod === "ORANGE_MONEY"
              ? "ESCROW_HELD"
              : "PENDING",
          totalAmount: finalAmount,
          deliveryFullName,
          deliveryPhone,
          deliveryAddressLine1,
          deliveryAddressLine2,
          deliveryCity,
          deliveryState,
          deliveryPostalCode,
          deliveryCountry,
          couponId,
          couponCode: couponCodeDb,
          couponDiscount,
          status: "PENDING",
          items: {
            create: orderItemsToCreate
          }
        }
      })

      if (couponId) {
        await tx.couponUsage.create({
          data: {
            couponId,
            userId: session.user.id,
            foodOrderId: order.id
          }
        })
      }

      return order
    })

    let afriTxnId: string | undefined = undefined
    let ussdPromptSent = false
    let pushMessage = ""
    let flotPaymentLink: string | null = null
    let flotCode: string | null = null
    let flotOrderId: string | null = null
    let omPaymentUrl: string | null = null
    let omOrderId: string | null = null
    let omPayToken: string | null = null
    let omCurrency: string | undefined = undefined

    await logPaymentEvent({
      paymentSection: "FOOD_ORDER",
      entityId: result.id,
      entityRef: result.orderNumber,
      foodOrderId: result.id,
      userId: session.user.id,
      gateway: requestedPaymentMethod,
      subMethod: requestedPaymentMethod === "FLOAT" ? flotPaymentType : null,
      eventType: "INITIATED",
      status: "INITIATED",
      source: "Web Food Checkout",
      channel: "WEB",
      amount: result.totalAmount,
      payerPhone: payerPhone || null,
      payerEmail: session.user.email || null,
      message: `Food order ${result.orderNumber} checkout initiated via ${requestedPaymentMethod}`,
      requestPayload: {
        paymentMethod: requestedPaymentMethod,
        flotPaymentType: requestedPaymentMethod === "FLOAT" ? flotPaymentType : undefined,
        couponCode: result.couponCode || undefined,
      },
      request,
    })

    if (
      (requestedPaymentMethod === "AFRIMONEY" ||
        requestedPaymentMethod === "FLOAT" ||
        requestedPaymentMethod === "ORANGE_MONEY") &&
      result.totalAmount <= 0
    ) {
      const reconciled = await reconcileFoodOrderPayment(result.id, {
        outcome: "COMPLETED",
        method: requestedPaymentMethod,
        sourceLabel: "100% Coupon Food Checkout",
        channel: "WEB",
      })
      if (reconciled) {
        result.status = "CONFIRMED"
        result.paymentStatus = "COMPLETED"
        result.settlementStatus = "ESCROW_HELD"
        result.paidAt = reconciled.paidAt ?? new Date()
      }
    } else if (requestedPaymentMethod === "AFRIMONEY") {
      const mainConfig = getAfriMoneyConfig("MAIN")
      const externalRef = buildAfriMoneyExternalRef("FOOD", result.id)
      const startedAt = Date.now()
      try {
        const pushResult = await initiateAfriMoneyPushUssd(
          {
            amount: result.totalAmount,
            payerMsisdn: payerPhone,
            externalReferenceId: externalRef,
            remarks: `Food Order ${result.orderNumber}`,
          },
          mainConfig
        )
        const durationMs = Date.now() - startedAt

        if (pushResult.success) {
          ussdPromptSent = true
          afriTxnId = pushResult.txnId
          pushMessage = pushResult.message || "USSD push prompt sent to your phone. Please enter your AfriMoney PIN."
          await prisma.foodOrder.update({
            where: { id: result.id },
            data: {
              afriFtxnId: externalRef,
              afriTxnId: pushResult.txnId || null,
              afriMsisdn: payerPhone,
              afriMerchantWallet: mainConfig.merchantMsisdn || null,
              accountBucket: "MAIN",
            },
          })
          await logPaymentEvent({
            paymentSection: "FOOD_ORDER",
            entityId: result.id,
            entityRef: result.orderNumber,
            foodOrderId: result.id,
            userId: session.user.id,
            gateway: "AFRIMONEY",
            eventType: "HOLD_PENDING",
            status: "PENDING",
            previousStatus: "INITIATED",
            source: "Web Food Checkout",
            channel: "WEB",
            amount: result.totalAmount,
            payerPhone,
            gatewayTxnId: pushResult.txnId || null,
            gatewayFtxnId: externalRef,
            merchantWallet: mainConfig.merchantMsisdn || null,
            accountBucket: "MAIN",
            gatewayStatusCode: pushResult.status || null,
            durationMs,
            message: pushMessage,
            requestPayload: { amount: result.totalAmount, payerMsisdn: payerPhone, externalReferenceId: externalRef },
            responsePayload: pushResult.raw ?? pushResult.data ?? pushResult,
            request,
          })
        } else {
          await logPaymentEvent({
            paymentSection: "FOOD_ORDER",
            entityId: result.id,
            entityRef: result.orderNumber,
            foodOrderId: result.id,
            userId: session.user.id,
            gateway: "AFRIMONEY",
            eventType: "GATEWAY_REJECTED",
            status: "FAILED",
            previousStatus: "INITIATED",
            source: "Web Food Checkout",
            channel: "WEB",
            amount: result.totalAmount,
            payerPhone,
            gatewayTxnId: pushResult.txnId || null,
            gatewayFtxnId: externalRef,
            gatewayStatusCode: pushResult.status || null,
            durationMs,
            errorReason: pushResult.message || "Failed to initiate AfriMoney USSD payment",
            requestPayload: { amount: result.totalAmount, payerMsisdn: payerPhone, externalReferenceId: externalRef },
            responsePayload: pushResult.raw ?? pushResult.data ?? pushResult,
            request,
          })
          // Push failed - rollback
          await prisma.couponUsage.deleteMany({
            where: { foodOrderId: result.id },
          }).catch(() => null)
          await prisma.foodOrder.delete({ where: { id: result.id } }).catch(() => null)
          return NextResponse.json(
            { success: false, error: pushResult.message || "Failed to initiate AfriMoney USSD payment. Please check your phone number and try again." },
            { status: 400 }
          )
        }
      } catch (pushErr: any) {
        await logPaymentEvent({
          paymentSection: "FOOD_ORDER",
          entityId: result.id,
          entityRef: result.orderNumber,
          foodOrderId: result.id,
          userId: session.user.id,
          gateway: "AFRIMONEY",
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: "INITIATED",
          source: "Web Food Checkout",
          channel: "WEB",
          amount: result.totalAmount,
          payerPhone,
          gatewayFtxnId: externalRef,
          durationMs: Date.now() - startedAt,
          errorReason: pushErr?.message || "AfriMoney connection error",
          requestPayload: { amount: result.totalAmount, payerMsisdn: payerPhone, externalReferenceId: externalRef },
          request,
        })
        await prisma.couponUsage.deleteMany({
          where: { foodOrderId: result.id },
        }).catch(() => null)
        await prisma.foodOrder.delete({ where: { id: result.id } }).catch(() => null)
        return NextResponse.json(
          { success: false, error: `AfriMoney connection error: ${pushErr?.message || "Payment service unavailable"}` },
          { status: 502 }
        )
      }
    } else if (requestedPaymentMethod === "FLOAT") {
      const externalRef = `FOOD_${result.id}`
      const startedAt = Date.now()
      try {
        const flotRes = await createFlotPaymentLink({
          orderId: externalRef,
          amount: result.totalAmount,
          currency: "SLE",
          type: flotPaymentType,
        })
        const durationMs = Date.now() - startedAt

        flotPaymentLink = flotRes.link
        flotCode = flotRes.code || null
        flotOrderId = externalRef

        await prisma.foodOrder.update({
          where: { id: result.id },
          data: {
            flotOrderId: externalRef,
            flotInternalOrderId: flotRes.id,
            flotPaymentLink: flotRes.link || flotRes.code || null,
            paymentMethod: "FLOAT",
            accountBucket: "MAIN",
          },
        })
        await logPaymentEvent({
          paymentSection: "FOOD_ORDER",
          entityId: result.id,
          entityRef: result.orderNumber,
          foodOrderId: result.id,
          userId: session.user.id,
          gateway: "FLOAT",
          subMethod: flotPaymentType,
          accountBucket: "MAIN",
          eventType: "HOLD_PENDING",
          status: "PENDING",
          previousStatus: "INITIATED",
          source: "Web Food Checkout",
          channel: "WEB",
          amount: result.totalAmount,
          flotOrderId: externalRef,
          flotInternalOrderId: flotRes.id,
          durationMs,
          message: "Float payment link created for food order",
          requestPayload: { orderId: externalRef, amount: result.totalAmount, currency: "SLE", type: flotPaymentType },
          responsePayload: flotRes,
          request,
        })
      } catch (flotErr: any) {
        await logPaymentEvent({
          paymentSection: "FOOD_ORDER",
          entityId: result.id,
          entityRef: result.orderNumber,
          foodOrderId: result.id,
          userId: session.user.id,
          gateway: "FLOAT",
          subMethod: flotPaymentType,
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: "INITIATED",
          source: "Web Food Checkout",
          channel: "WEB",
          amount: result.totalAmount,
          flotOrderId: externalRef,
          durationMs: Date.now() - startedAt,
          errorReason: flotErr?.message || "Float payment initiation failed",
          requestPayload: { orderId: externalRef, amount: result.totalAmount, currency: "SLE", type: flotPaymentType },
          request,
        })
        await prisma.couponUsage.deleteMany({
          where: { foodOrderId: result.id },
        }).catch(() => null)
        await prisma.foodOrder.delete({ where: { id: result.id } }).catch(() => null)
        return NextResponse.json(
          { success: false, error: `Float payment initiation failed: ${flotErr?.message || "Payment service unavailable"}` },
          { status: 502 }
        )
      }
    } else if (requestedPaymentMethod === "ORANGE_MONEY") {
      const mainConfig = getOrangeMoneyConfig("MAIN")
      const externalOrderId = buildOrangeMoneyOrderId("FOOD", result.id)
      const urls = buildOrangeMoneyUrls({ type: "food", entityId: result.id })
      const webPayRes = await createOrangeMoneyWebPayment(
        {
          orderId: externalOrderId,
          amount: result.totalAmount,
          returnUrl: urls.returnUrl,
          cancelUrl: urls.cancelUrl,
          notifUrl: urls.notifUrl,
          reference: `MEEEM ${result.orderNumber}`,
          lang: "en",
        },
        mainConfig
      )

      if (!webPayRes.success || !webPayRes.payToken || !webPayRes.paymentUrl) {
        await logPaymentEvent({
          paymentSection: "FOOD_ORDER",
          entityId: result.id,
          entityRef: result.orderNumber,
          foodOrderId: result.id,
          userId: session.user.id,
          gateway: "ORANGE_MONEY",
          accountBucket: "MAIN",
          eventType: "GATEWAY_REJECTED",
          status: "FAILED",
          previousStatus: "INITIATED",
          source: "Web Food Checkout",
          channel: "WEB",
          amount: result.totalAmount,
          currency: mainConfig.currency,
          omOrderId: externalOrderId,
          httpStatus: webPayRes.httpStatus,
          gatewayStatusCode: webPayRes.errorCode || String(webPayRes.httpStatus),
          durationMs: webPayRes.durationMs,
          errorReason: webPayRes.errorMessage || "Orange Money WebPay initiation failed",
          responsePayload: webPayRes.raw,
          request,
        })
        await prisma.couponUsage.deleteMany({ where: { foodOrderId: result.id } }).catch(() => null)
        await prisma.foodOrder.delete({ where: { id: result.id } }).catch(() => null)
        return NextResponse.json(
          { success: false, error: webPayRes.errorMessage || "Orange Money payment initiation failed. Please try again." },
          { status: 502 }
        )
      }

      omPaymentUrl = webPayRes.paymentUrl
      omOrderId = webPayRes.orderId
      omPayToken = webPayRes.payToken
      omCurrency = webPayRes.currency
      pushMessage = "Orange Money WebPay checkout link created. Complete payment to confirm your food order."

      await prisma.foodOrder.update({
        where: { id: result.id },
        data: {
          paymentMethod: "ORANGE_MONEY",
          omOrderId: webPayRes.orderId,
          omPayToken: webPayRes.payToken,
          omNotifToken: webPayRes.notifToken,
          omPaymentUrl: webPayRes.paymentUrl,
          omMerchantWallet: mainConfig.channelMsisdn || null,
          omAmountSent: webPayRes.amountSent,
          accountBucket: "MAIN",
        },
      })

      await logPaymentEvent({
        paymentSection: "FOOD_ORDER",
        entityId: result.id,
        entityRef: result.orderNumber,
        foodOrderId: result.id,
        userId: session.user.id,
        gateway: "ORANGE_MONEY",
        accountBucket: "MAIN",
        merchantWallet: mainConfig.channelMsisdn || null,
        eventType: "HOLD_PENDING",
        status: "PENDING",
        previousStatus: "INITIATED",
        source: "Web Food Checkout",
        channel: "WEB",
        amount: result.totalAmount,
        currency: webPayRes.currency,
        omOrderId: webPayRes.orderId,
        omPayToken: webPayRes.payToken,
        httpStatus: webPayRes.httpStatus,
        gatewayStatusCode: String(webPayRes.httpStatus),
        durationMs: webPayRes.durationMs,
        message: "Orange Money WebPay link created for food order",
        responsePayload: { ...webPayRes.raw, notif_token: undefined },
        request,
      })
    }

    // ── Send Email, SMS & Mobile FCM Push Notifications (Only for COD here; prepaid sent on payment confirmation)
    if (requestedPaymentMethod === "COD") {
      await logPaymentEvent({
        paymentSection: "FOOD_ORDER",
        entityId: result.id,
        entityRef: result.orderNumber,
        foodOrderId: result.id,
        userId: session.user.id,
        gateway: "COD",
        eventType: "HOLD_PENDING",
        status: "PENDING",
        previousStatus: "INITIATED",
        source: "Web Food Checkout",
        channel: "WEB",
        amount: result.totalAmount,
        payerPhone: payerPhone || null,
        message: `Cash on Delivery food order ${result.orderNumber} confirmed`,
        request,
      })
      await notifyFoodOrderConfirmed(result.id)
    }

    return NextResponse.json({
      success: true,
      data: result,
      paymentMethod: requestedPaymentMethod,
      ussdPromptSent,
      requiresPaymentVerification: ussdPromptSent || Boolean(omPaymentUrl),
      ...(ussdPromptSent
        ? {
            pollingTimeoutSeconds: AFRIMONEY_POLLING_CONFIG.timeoutSeconds,
            pollingIntervalMs: AFRIMONEY_POLLING_CONFIG.intervalMs,
          }
        : {}),
      afriTxnId,
      flotPaymentLink,
      flotCode,
      ussdCode: flotCode,
      flotPaymentType,
      flotOrderId,
      omPaymentUrl,
      omOrderId,
      omPayToken,
      omCurrency,
      message: pushMessage
    }, { status: 201 })
  } catch (error: any) {
    console.error("Web place food order error:", error)
    return NextResponse.json({ success: false, error: error.message || "Internal server error" }, { status: 500 })
  }
}
