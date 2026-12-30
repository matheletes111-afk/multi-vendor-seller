import fs from "node:fs"
import path from "node:path"
import {
  buildAfriMoneyExternalRef,
  getAfriMoneyConfig,
  initiateAfriMoneyCashIn,
  queryAfriMoneyMerchantBalance,
  queryAfriMoneyPaymentStatus,
  verifyAfriMoneySubscriberForCashIn,
} from "../src/lib/afrimoney"

function loadEnvFile(): void {
  const envPath = path.resolve(process.cwd(), ".env")
  if (!fs.existsSync(envPath)) return
  const raw = fs.readFileSync(envPath, "utf-8")
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const eqIdx = trimmed.indexOf("=")
    if (eqIdx <= 0) continue
    const key = trimmed.slice(0, eqIdx).trim()
    let val = trimmed.slice(eqIdx + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    if (!process.env[key]) {
      process.env[key] = val
    }
  }
}

function getArg(flag: string): string | null {
  const prefix = `--${flag}=`
  const hit = process.argv.find((a) => a.startsWith(prefix))
  return hit ? hit.slice(prefix.length).trim() : null
}

async function main(): Promise<void> {
  loadEnvFile()

  const execute = process.argv.includes("--execute")
  const targetArg = getArg("msisdn")
  const amountRaw = Number(getArg("amount") || "0.01")
  const amount = Number.isFinite(amountRaw) && amountRaw > 0 ? Number(amountRaw.toFixed(2)) : 0.01

  const mainConfig = getAfriMoneyConfig("MAIN")
  console.log("1) Checking MAIN wallet config & balance:", {
    bridgeUrl: mainConfig.bridgeUrl,
    merchantMsisdn: mainConfig.merchantMsisdn,
    hasPin: Boolean(mainConfig.merchantPin),
    hasConsumerKey: Boolean(mainConfig.consumerKey),
    hasBridgeKey: Boolean(mainConfig.bridgeKey),
    cashInPath: mainConfig.cashInPath,
  })

  const balanceRes = await queryAfriMoneyMerchantBalance("MAIN")
  console.log("   MAIN Balance Result:", {
    ok: balanceRes.ok,
    msisdn: balanceRes.msisdn,
    balance: balanceRes.balance,
    frozenBalance: balanceRes.frozenBalance,
    message: balanceRes.message,
  })

  const candidates = targetArg ? [targetArg] : ["076300000", "088300000"]
  const verifiedCandidates: Array<{ msisdn: string; ok: boolean; fullName: string | null; message: string }> = []

  for (const num of candidates) {
    const sub = await verifyAfriMoneySubscriberForCashIn(num, mainConfig)
    console.log(`2) Subscriber Check (${num}):`, {
      ok: sub.ok,
      msisdn: sub.msisdn,
      exists: sub.exists,
      isActive: sub.isActive,
      isBarredAsReceiver: sub.isBarredAsReceiver,
      fullName: sub.fullName,
      userType: sub.userType,
      message: sub.message,
    })
    verifiedCandidates.push({
      msisdn: sub.msisdn,
      ok: sub.ok,
      fullName: sub.fullName ?? null,
      message: sub.message,
    })
  }

  if (!execute) {
    console.log("\nDry-run complete (no money sent). Pass --execute to run live CashIn.")
    return
  }

  const chosen =
    (targetArg
      ? verifiedCandidates[0]
      : verifiedCandidates.find((c) => c.ok)) || verifiedCandidates[0]

  if (!chosen || !chosen.ok) {
    console.error("\nAborted CashIn: No verified active AfriMoney receiver found among:", verifiedCandidates)
    process.exitCode = 1
    return
  }

  const externalRef = buildAfriMoneyExternalRef("TST", `CASHIN${Date.now()}`, true)
  console.log(`\n3) Executing LIVE CashIn of SLE ${amount.toFixed(2)} to ${chosen.msisdn} (${chosen.fullName || "Subscriber"}) | Ref: ${externalRef}...`)

  const cashInRes = await initiateAfriMoneyCashIn(
    {
      amount,
      receiverMsisdn: chosen.msisdn,
      externalReferenceId: externalRef,
      remarks: "MEEEM 0.01 CashIn Check",
    },
    mainConfig
  )

  console.log("   CashIn Response:", {
    success: cashInRes.success,
    isAmbiguous: cashInRes.isAmbiguous,
    status: cashInRes.status,
    transactionId: cashInRes.transactionId,
    externalReferenceId: cashInRes.externalReferenceId,
    serviceRequestId: cashInRes.serviceRequestId,
    txnStatus: cashInRes.txnStatus,
    message: cashInRes.message,
    raw: cashInRes.raw,
  })

  if (!cashInRes.success && cashInRes.isAmbiguous) {
    console.log("   Ambiguous response — running Status Enquiry...")
    const statusRes = await queryAfriMoneyPaymentStatus(
      {
        afriFtxnId: externalRef,
        afriTxnId: cashInRes.transactionId || null,
      },
      mainConfig
    )
    console.log("   Status Enquiry Result:", statusRes.parsed)
  }

  const afterBalance = await queryAfriMoneyMerchantBalance("MAIN")
  console.log("4) MAIN Balance After Test:", {
    ok: afterBalance.ok,
    balance: afterBalance.balance,
    message: afterBalance.message,
  })
}

main().catch((err) => {
  console.error("Script error:", err)
  process.exit(1)
})
