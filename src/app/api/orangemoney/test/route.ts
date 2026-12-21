import crypto from "crypto"
import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { isAdmin } from "@/lib/rbac"
import {
  buildOrangeMoneyOrderId,
  buildOrangeMoneyPtxn,
  buildOrangeMoneyUrls,
  createOrangeMoneyWebPayment,
  getOrangeMoneyAccessToken,
  getOrangeMoneyConfig,
  maskOrangeSecret,
  queryOrangeMoneyCellcubeStatus,
  queryOrangeMoneyKyc,
  queryOrangeMoneyTransactionStatus,
  resolveOrangeMoneyWalletRole,
} from "@/lib/orangemoney"

export const dynamic = "force-dynamic"

function safeSecretMatch(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

/**
 * Diagnostic & Connectivity Test API for Orange Money SL (WebPay + Cellcube P2P Bridge).
 * Mirrors `/api/afrimoney/test` without altering AfriMoney routes.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const action = (searchParams.get("action") || "").trim().toLowerCase()
  const walletRole = resolveOrangeMoneyWalletRole(searchParams.get("wallet"))
  const config = getOrangeMoneyConfig(walletRole)

  const session = await auth().catch(() => null)
  const isAuthorizedAdmin = session?.user ? isAdmin(session.user) : false

  const configuredDiagSecret = (process.env.ORANGEMONEY_TEST_SECRET || "").trim()
  const headerSecret = request.headers.get("x-test-secret")?.trim() || ""
  const querySecret = searchParams.get("secret")?.trim() || ""
  const hasSecretMatch =
    Boolean(configuredDiagSecret) &&
    (safeSecretMatch(headerSecret, configuredDiagSecret) ||
      safeSecretMatch(querySecret, configuredDiagSecret))

  if (!isAuthorizedAdmin && !hasSecretMatch) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const tokenProbe = await getOrangeMoneyAccessToken(config, action === "token_refresh")

  let actionResult: any = null

  if (action === "webpay_test") {
    const rawAmount = Number(searchParams.get("amount"))
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 && rawAmount <= 5000 ? rawAmount : 1
    const orderId = buildOrangeMoneyOrderId("TST", `${Date.now()}`)
    const urls = buildOrangeMoneyUrls({ type: "ord", entityId: orderId })
    actionResult = await createOrangeMoneyWebPayment(
      {
        orderId,
        amount,
        returnUrl: urls.returnUrl,
        cancelUrl: urls.cancelUrl,
        notifUrl: urls.notifUrl,
      },
      config
    )
  } else if (action === "status_test") {
    const orderId = searchParams.get("orderId")?.trim() || ""
    const payToken = searchParams.get("payToken")?.trim() || ""
    const amount = Number(searchParams.get("amount")) || 1
    actionResult = await queryOrangeMoneyTransactionStatus({ orderId, amount, payToken }, config)
  } else if (action === "kyc") {
    const msisdn = searchParams.get("msisdn")?.trim() || config.p2pTestReceiverMsisdn || "78606638"
    actionResult = await queryOrangeMoneyKyc(msisdn, config)
  } else if (action === "p2p_status") {
    const ref = searchParams.get("ref")?.trim() || buildOrangeMoneyPtxn()
    actionResult = await queryOrangeMoneyCellcubeStatus(ref, config)
  }

  return NextResponse.json({
    ok: tokenProbe.ok,
    gateway: "ORANGE_MONEY",
    walletRole,
    env: config.env,
    currency: config.currency,
    webPayBaseUrl: config.webPayBaseUrl,
    tokenUrl: config.tokenUrl,
    channelMsisdn: config.channelMsisdn,
    merchantCode: config.merchantCode || "NOT_CONFIGURED",
    merchantKeyMasked: maskOrangeSecret(config.merchantKey),
    clientIdMasked: maskOrangeSecret(config.clientId),
    hasClientSecret: Boolean(config.clientSecret),
    hasChannelPin: Boolean(config.channelPin),
    hasBridgeUrl: Boolean(config.bridgeUrl),
    hasBridgeKey: Boolean(config.bridgeKey),
    b2cEnabled: config.b2cEnabled,
    p2pTestReceiverMsisdn: config.p2pTestReceiverMsisdn || null,
    oauthTokenCheck: {
      ok: tokenProbe.ok,
      httpStatus: tokenProbe.httpStatus ?? null,
      durationMs: tokenProbe.durationMs,
      error: tokenProbe.error || null,
    },
    action: action || "status",
    actionResult,
  })
}
