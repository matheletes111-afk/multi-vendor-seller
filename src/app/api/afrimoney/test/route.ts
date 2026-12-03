import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { isAdmin } from "@/lib/rbac"
import {
  buildAfriMoneyExternalRef,
  getAfriMoneyConfig,
  maskKey,
  checkBridgeHealth,
  testBridgeTunnel,
  testOAuthToken,
  initiateAfriMoneyPushUssd,
  queryAfriMoneyPaymentStatus,
} from "@/lib/afrimoney"
import {
  reconcileFoodOrderPayment,
  reconcileHotelBookingPayment,
  reconcileOrderPayment,
} from "@/lib/afrimoney-reconcile"

export const dynamic = "force-dynamic"

/**
 * Diagnostic & Connectivity Test API for AfriMoney Payment Gateway & Bridge
 *
 * Usage:
 * - Direct Browser / Postman: GET /api/afrimoney/test?secret=meeem_afrimoney_test
 * - Trigger Push USSD Test: GET /api/afrimoney/test?secret=meeem_afrimoney_test&action=push_test&msisdn=033600171
 * - Query Specific Order/Food/Hotel: GET /api/afrimoney/test?secret=meeem_afrimoney_test&orderId=<id_or_orderNumber>
 * - Query Specific Refs: GET /api/afrimoney/test?secret=meeem_afrimoney_test&action=query_test&ref=<ftxnId>&txnId=<txnId>
 * - Or logged in as Admin session
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const secretParam = searchParams.get("secret")
  const action = searchParams.get("action")
  const testMsisdn = searchParams.get("msisdn") || "033600171"
  const refParam = searchParams.get("ref")
  const txnIdParam = searchParams.get("txnId")
  const orderIdParam = searchParams.get("orderId")?.trim() || null
  const shouldReconcile = searchParams.get("reconcile") === "true"
  const probeTunnel = searchParams.get("probeTunnel") === "true"

  // Authentication check
  const session = await auth().catch(() => null)
  const isAuthorizedAdmin = session?.user ? isAdmin(session.user) : false

  const config = getAfriMoneyConfig()

  const privateAllowedSecrets = [
    process.env.AFRIMONEY_TEST_SECRET,
    process.env.INTERNAL_API_SECRET,
    process.env.CRON_SECRET,
    process.env.AFRIMONEY_BRIDGE_KEY,
  ].filter(Boolean) as string[]

  const readOnlyDiagnosticSecrets = [
    "meeem_afrimoney_test",
    ...privateAllowedSecrets,
  ]

  const isAuthorizedByPrivateSecret = Boolean(
    secretParam && privateAllowedSecrets.includes(secretParam)
  )
  const isAuthorizedBySecret = Boolean(
    secretParam && readOnlyDiagnosticSecrets.includes(secretParam)
  )

  if (!isAuthorizedAdmin && !isAuthorizedBySecret) {
    return NextResponse.json(
      {
        error: "Unauthorized",
        hint: "Provide a valid secret or log in as Admin to run AfriMoney diagnostics.",
      },
      { status: 401 }
    )
  }

  // Mutating operations (live Push USSD initiation or DB reconciliation) require Admin or a private env secret
  const isMutatingAction = action === "push_test" || shouldReconcile
  if (isMutatingAction && !isAuthorizedAdmin && !isAuthorizedByPrivateSecret) {
    return NextResponse.json(
      {
        error: "Forbidden: Admin session or private environment secret required for push_test or reconcile.",
      },
      { status: 403 }
    )
  }

  // 1. Environment Variables Audit
  const envAudit = {
    bridgeUrl: config.bridgeUrl,
    hasBridgeKey: Boolean(config.bridgeKey),
    bridgeKeyPreview: maskKey(config.bridgeKey),
    hasConsumerKey: Boolean(config.consumerKey),
    consumerKeyPreview: maskKey(config.consumerKey),
    hasConsumerSecret: Boolean(config.consumerSecret),
    consumerSecretPreview: maskKey(config.consumerSecret),
    merchantMsisdn: config.merchantMsisdn || "123000306",
    hasApiKey: Boolean(config.apiKey),
    apiKeyPreview: maskKey(config.apiKey),
    tokenUrl: config.tokenUrl,
    callbackUrl: "https://www.meeemsl.com/api/afrimoney/callback",
  }

  // 2. Step 1: Health check of public bridge domain
  const healthCheck = await checkBridgeHealth(config.bridgeUrl)

  // 3. Step 2: OAuth Token test FIRST so we do not send unnecessary unauthenticated requests to push-ussd
  const oauthTest = await testOAuthToken(config)

  // 4. Step 3: Bridge tunnel check — only run raw unauthenticated push-ussd probe if OAuth couldn't reach WSO2 or explicitly requested
  const oauthReachedGateway =
    oauthTest.attempted && oauthTest.status > 0 && oauthTest.status !== 504
  const shouldRunRawTunnelProbe =
    probeTunnel || (!action && !orderIdParam && !oauthReachedGateway)

  const tunnelTest = shouldRunRawTunnelProbe
    ? await testBridgeTunnel(config.bridgeUrl, config.bridgeKey)
    : {
        status: oauthTest.status || 200,
        headers: {} as Record<string, string>,
        body: "",
        verdict: (oauthTest.status === 504 || oauthTest.status === 0
          ? "VPN_TUNNEL_DOWN_OR_TIMEOUT"
          : !config.bridgeKey
          ? "INVALID_BRIDGE_KEY"
          : "TUNNEL_CONNECTED_AND_GATEWAY_REACHED") as
          | "TUNNEL_CONNECTED_AND_GATEWAY_REACHED"
          | "INVALID_BRIDGE_KEY"
          | "VPN_TUNNEL_DOWN_OR_TIMEOUT"
          | "UNEXPECTED_RESPONSE",
        message: oauthTest.success
          ? "Verified via OAuth token exchange across IPSec VPN tunnel without sending unauthenticated push-ussd probes."
          : oauthTest.message,
      }

  // 5. Optional Action: Push USSD Test Initiation
  let pushTestResult: any = null
  if (action === "push_test") {
    const testRef = buildAfriMoneyExternalRef("TST", String(Date.now()), false)
    try {
      pushTestResult = await initiateAfriMoneyPushUssd(
        {
          amount: 1,
          payerMsisdn: testMsisdn,
          externalReferenceId: testRef,
          remarks: "Test 1 SLE Push USSD",
        },
        config
      )
    } catch (err: any) {
      pushTestResult = {
        success: false,
        error: err?.message || String(err),
      }
    }
  }

  // 6. Optional Action: Query Transaction Status (supports ref, txnId, or orderId DB lookup)
  let queryResult: any = null
  if ((action === "query_test" && (refParam || txnIdParam)) || orderIdParam) {
    try {
      if (orderIdParam) {
        const order = await prisma.order.findFirst({
          where: { OR: [{ id: orderIdParam }, { orderNumber: orderIdParam }] },
          select: {
            id: true,
            orderNumber: true,
            status: true,
            paymentStatus: true,
            paymentMethod: true,
            totalAmount: true,
            afriFtxnId: true,
            afriTxnId: true,
            afriMsisdn: true,
            createdAt: true,
            paidAt: true,
          },
        })
        const foodOrder = !order
          ? await prisma.foodOrder.findFirst({
              where: { OR: [{ id: orderIdParam }, { orderNumber: orderIdParam }] },
              select: {
                id: true,
                orderNumber: true,
                status: true,
                paymentStatus: true,
                paymentMethod: true,
                totalAmount: true,
                afriFtxnId: true,
                afriTxnId: true,
                afriMsisdn: true,
                createdAt: true,
                paidAt: true,
              },
            })
          : null
        const hotelBooking =
          !order && !foodOrder
            ? await prisma.hotelBooking.findFirst({
                where: { id: orderIdParam },
                select: {
                  id: true,
                  status: true,
                  paymentStatus: true,
                  paymentMethod: true,
                  totalPrice: true,
                  afriFtxnId: true,
                  afriTxnId: true,
                  afriMsisdn: true,
                  createdAt: true,
                  paidAt: true,
                },
              })
            : null

        const targetType = order
          ? "ORDER"
          : foodOrder
          ? "FOOD_ORDER"
          : hotelBooking
          ? "HOTEL_BOOKING"
          : null
        const targetRecord = order || foodOrder || hotelBooking

        if (!targetRecord) {
          queryResult = { found: false, orderId: orderIdParam }
        } else {
          const enquiry = await queryAfriMoneyPaymentStatus(
            {
              afriFtxnId: targetRecord.afriFtxnId,
              afriTxnId: targetRecord.afriTxnId,
            },
            config
          )

          let reconcileResult: any = null
          if (
            shouldReconcile &&
            (enquiry.parsed.outcome === "COMPLETED" || enquiry.parsed.outcome === "FAILED")
          ) {
            const payload = {
              outcome: enquiry.parsed.outcome,
              method: "AFRIMONEY" as const,
              txnId: enquiry.parsed.txnId,
              ftxnId: enquiry.parsed.ftxnId || targetRecord.afriFtxnId,
              payerMsisdn: enquiry.parsed.payerMsisdn,
              amount: enquiry.parsed.amount,
              sourceLabel: "Admin AfriMoney Diagnostic Reconcile",
            }
            if (targetType === "ORDER") {
              reconcileResult = await reconcileOrderPayment(targetRecord.id, payload)
            } else if (targetType === "FOOD_ORDER") {
              reconcileResult = await reconcileFoodOrderPayment(targetRecord.id, payload)
            } else if (targetType === "HOTEL_BOOKING") {
              reconcileResult = await reconcileHotelBookingPayment(targetRecord.id, payload)
            }
          }

          queryResult = {
            found: true,
            entityType: targetType,
            record: {
              id: targetRecord.id,
              orderNumber: (targetRecord as any).orderNumber || null,
              status: targetRecord.status,
              paymentStatus: targetRecord.paymentStatus,
              paymentMethod: targetRecord.paymentMethod,
              afriFtxnId: targetRecord.afriFtxnId,
              afriTxnId: targetRecord.afriTxnId,
              afriMsisdn: targetRecord.afriMsisdn ? maskKey(targetRecord.afriMsisdn) : null,
              createdAt: targetRecord.createdAt,
              paidAt: targetRecord.paidAt,
            },
            enquiry,
            reconcileResult,
          }
        }
      } else {
        queryResult = await queryAfriMoneyPaymentStatus(
          { afriFtxnId: refParam, afriTxnId: txnIdParam },
          config
        )
      }
    } catch (err: any) {
      queryResult = {
        success: false,
        error: err?.message || String(err),
      }
    }
  }

  // Determine overall readiness
  const isBridgeAlive = healthCheck.ok
  const isTunnelPassing =
    tunnelTest.verdict === "TUNNEL_CONNECTED_AND_GATEWAY_REACHED"
  const isOAuthWorking = oauthTest.success
  const isReadyToProceed = isBridgeAlive && isTunnelPassing && isOAuthWorking

  let nextAction = ""
  if (!config.bridgeKey) {
    nextAction =
      "CRITICAL: Set AFRIMONEY_BRIDGE_KEY in your .env or AWS Amplify Console environment variables."
  } else if (!isBridgeAlive) {
    nextAction =
      "Check server DNS / Nginx status for afrimoney.meeemsl.com (port 443)."
  } else if (tunnelTest.verdict === "VPN_TUNNEL_DOWN_OR_TIMEOUT") {
    nextAction =
      "The strongSwan IPSec VPN tunnel is down or timing out. Contact DevOps to run `sudo swanctl --list-sas`."
  } else if (tunnelTest.verdict === "INVALID_BRIDGE_KEY") {
    nextAction =
      "AFRIMONEY_BRIDGE_KEY in .env does not match the key on the server. Update AFRIMONEY_BRIDGE_KEY."
  } else if (!oauthTest.success) {
    nextAction =
      "OAuth token retrieval failed. Check Consumer Key and Consumer Secret."
  } else {
    nextAction =
      "Everything is 100% OPERATIONAL! Ready to trigger Push USSD payments."
  }

  return NextResponse.json({
    timestamp: new Date().toISOString(),
    readyToProceed: isReadyToProceed,
    verdict: isReadyToProceed ? "READY_TO_PROCEED" : "ATTENTION_REQUIRED",
    nextAction,
    summary: {
      bridgeReachable: isBridgeAlive,
      vpnTunnelConnected: isTunnelPassing,
      oauthConfigured: isOAuthWorking,
    },
    environment: envAudit,
    diagnostics: {
      step1_healthCheck: healthCheck,
      step2_bridgeTunnel: {
        verdict: tunnelTest.verdict,
        httpStatus: tunnelTest.status,
        message: tunnelTest.message,
        responsePreview:
          tunnelTest.body.length > 500
            ? `${tunnelTest.body.slice(0, 500)}...`
            : tunnelTest.body,
      },
      step3_oauthToken: oauthTest,
      step4_pushTest: pushTestResult,
      step5_queryTest: queryResult,
    },
  })
}
