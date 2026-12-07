import { NextRequest, NextResponse } from "next/server"
import { stripe } from "@/lib/stripe"
import { prisma } from "@/lib/prisma"
import { headers } from "next/headers"
import { createPlanSnapshot } from "@/lib/subscriptions"
import { recordSellerCouponUsage } from "@/lib/coupons"
import { logPaymentEvent } from "@/lib/payment-logger"

export async function POST(request: NextRequest) {
  const body = await request.text()
  const signature = (await headers()).get("stripe-signature")

  if (!signature) {
    await logPaymentEvent({
      paymentSection: "ORDER",
      correlationKey: "UNMATCHED:STRIPE:NO_SIGNATURE",
      gateway: "STRIPE",
      eventType: "WEBHOOK_RECEIVED",
      status: "FAILED",
      source: "Stripe Webhook",
      channel: "WEBHOOK",
      httpStatus: 400,
      errorReason: "Missing stripe-signature header",
      request,
    })
    return NextResponse.json({ error: "No signature" }, { status: 400 })
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) {
    return NextResponse.json({ error: "Webhook secret not configured" }, { status: 500 })
  }

  let event
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret)
  } catch (err: any) {
    console.error("Webhook signature verification failed:", err.message)
    await logPaymentEvent({
      paymentSection: "ORDER",
      correlationKey: "UNMATCHED:STRIPE:BAD_SIGNATURE",
      gateway: "STRIPE",
      eventType: "WEBHOOK_RECEIVED",
      status: "FAILED",
      source: "Stripe Webhook",
      channel: "WEBHOOK",
      httpStatus: 400,
      errorReason: err?.message || "Invalid Stripe signature",
      request,
    })
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as any
        const metadata = session.metadata

        if (metadata?.sellerId && metadata?.planId) {
          // Handle subscription creation
          const subscription = await stripe.subscriptions.retrieve(session.subscription)
          const plan = await prisma.plan.findUnique({ where: { id: metadata.planId } })
          const snapshot = plan ? createPlanSnapshot(plan) : undefined

          let paidPrice = plan?.price ?? 0
          if (metadata.couponId) {
            const coupon = await prisma.coupon.findUnique({ where: { id: metadata.couponId } })
            if (coupon && plan) {
              let discountAmount = 0
              if (coupon.discountType === "PERCENTAGE") {
                discountAmount = (plan.price * coupon.discountValue) / 100
              } else {
                discountAmount = Math.min(coupon.discountValue, plan.price)
              }
              paidPrice = Math.max(0, plan.price - discountAmount)
            }
          }

          const sub = await prisma.subscription.upsert({
            where: { sellerId: metadata.sellerId },
            update: {
              planId: metadata.planId,
              paidPrice,
              planSnapshot: snapshot,
              status: subscription.status === "active" ? "ACTIVE" : "TRIALING",
              stripeCustomerId: subscription.customer as string,
              stripeSubscriptionId: subscription.id,
              stripePriceId: subscription.items.data[0]?.price.id,
              currentPeriodStart: new Date(subscription.current_period_start * 1000),
              currentPeriodEnd: new Date(subscription.current_period_end * 1000),
            },
            create: {
              sellerId: metadata.sellerId,
              planId: metadata.planId,
              paidPrice,
              planSnapshot: snapshot,
              status: subscription.status === "active" ? "ACTIVE" : "TRIALING",
              stripeCustomerId: subscription.customer as string,
              stripeSubscriptionId: subscription.id,
              stripePriceId: subscription.items.data[0]?.price.id,
              currentPeriodStart: new Date(subscription.current_period_start * 1000),
              currentPeriodEnd: new Date(subscription.current_period_end * 1000),
            },
          })

          if (metadata.couponId) {
            const seller = await prisma.seller.findUnique({ where: { id: metadata.sellerId } })
            if (seller) {
              await recordSellerCouponUsage({
                couponId: metadata.couponId,
                userId: seller.userId,
                subscriptionId: sub.id
              })
            }
          }

          await logPaymentEvent({
            paymentSection: "SUBSCRIPTION",
            entityId: sub.id,
            entityRef: sub.stripeSubscriptionId || sub.id,
            gateway: "STRIPE",
            eventType: "COMPLETED",
            status: "COMPLETED",
            source: "Stripe Webhook",
            channel: "WEBHOOK",
            amount: paidPrice,
            gatewayTxnId: subscription.id,
            gatewayStatusCode: subscription.status,
            message: `Stripe checkout session completed for seller subscription ${sub.id}`,
            responsePayload: { eventId: event.id, eventType: event.type, subscriptionId: subscription.id, sellerId: metadata.sellerId, planId: metadata.planId },
            request,
          })
        }
        break
      }

      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const subscription = event.data.object as any

        await prisma.subscription.updateMany({
          where: { stripeSubscriptionId: subscription.id },
          data: {
            status: subscription.status === "active" ? "ACTIVE" : "CANCELED",
            currentPeriodStart: new Date(subscription.current_period_start * 1000),
            currentPeriodEnd: new Date(subscription.current_period_end * 1000),
            cancelAtPeriodEnd: subscription.cancel_at_period_end,
          },
        })
        await logPaymentEvent({
          paymentSection: "SUBSCRIPTION",
          correlationKey: `SUBSCRIPTION:STRIPE:${subscription.id}`,
          entityRef: subscription.id,
          gateway: "STRIPE",
          eventType: event.type === "customer.subscription.deleted" ? "CANCELLED" : "WEBHOOK_RECEIVED",
          status: subscription.status === "active" ? "ACTIVE" : "CANCELLED",
          source: "Stripe Webhook",
          channel: "WEBHOOK",
          gatewayTxnId: subscription.id,
          gatewayStatusCode: subscription.status,
          message: `Stripe event ${event.type} (${subscription.status})`,
          responsePayload: { eventId: event.id, eventType: event.type, subscriptionId: subscription.id, status: subscription.status },
          request,
        })
        break
      }

      case "payment_intent.succeeded": {
        const paymentIntent = event.data.object as any
        const orderId = paymentIntent.metadata?.orderId

        if (orderId) {
          await prisma.payment.updateMany({
            where: { stripePaymentIntentId: paymentIntent.id },
            data: {
              status: "COMPLETED",
            },
          })

          const updatedOrder = await prisma.order.update({
            where: { id: orderId },
            data: {
              status: "CONFIRMED",
            },
          })
          await logPaymentEvent({
            paymentSection: "ORDER",
            entityId: updatedOrder.id,
            entityRef: updatedOrder.orderNumber,
            orderId: updatedOrder.id,
            userId: updatedOrder.customerId,
            gateway: "STRIPE",
            eventType: "COMPLETED",
            status: "COMPLETED",
            source: "Stripe Webhook",
            channel: "WEBHOOK",
            amount: typeof paymentIntent.amount_received === "number" ? paymentIntent.amount_received / 100 : updatedOrder.totalAmount,
            currency: typeof paymentIntent.currency === "string" ? paymentIntent.currency.toUpperCase() : "SLE",
            gatewayTxnId: paymentIntent.id,
            gatewayStatusCode: paymentIntent.status,
            message: `Stripe PaymentIntent ${paymentIntent.id} succeeded for order ${updatedOrder.orderNumber}`,
            responsePayload: { eventId: event.id, eventType: event.type, paymentIntentId: paymentIntent.id },
            request,
          })
        }
        break
      }
    }

    return NextResponse.json({ received: true })
  } catch (error) {
    console.error("Webhook handler error:", error)
    return NextResponse.json({ error: "Webhook handler failed" }, { status: 500 })
  }
}

