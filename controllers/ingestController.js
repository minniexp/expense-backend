const Transaction = require("../models/Transaction");
const {
  buildManualTransaction,
  deriveTransactionId,
  parseCardLast4Map,
  isSameTransaction,
} = require("../services/manualTransaction");

/**
 * Ingest transactions submitted from outside the web UI — currently an iOS Shortcut.
 *
 * Create-only by design. There is no read, update or delete on this path, so the credential it
 * requires is worth far less than a session token: someone holding it can add rows, not read
 * bank data.
 *
 * All derivation lives in services/manualTransaction.js, which is pure and unit-tested. This
 * layer only validates the envelope, resolves duplicates against the database, and persists.
 */

const MAX_BATCH = 100;

const { returnIdForMonth } = require("../services/returnLookup");

/**
 * Find a free ordinal for a content-derived id.
 *
 * The base id is the same for two genuinely identical purchases, and the live data proves
 * those are real — eleven groups share card, date, amount and description. So:
 *
 *   - if the base id already exists AND `allowDuplicate` was requested, take the next ordinal
 *   - otherwise reuse the base id, which makes a retried request upsert rather than duplicate
 */
/**
 * The row this one would duplicate, if there is one.
 *
 * Narrowed in the query on the three fields Mongo can compare exactly, then finished in JavaScript
 * so the description is judged by the same rule the id derivation uses — case-insensitive, runs of
 * whitespace collapsed. Doing that half in a regex would mean escaping arbitrary merchant text into
 * a pattern, which is a worse problem than fetching a handful of rows.
 */
async function findDuplicate(record) {
  const candidates = await Transaction.findAcross({
    date: record.date,
    amount: record.amount,
    transactionType: record.transactionType,
  });

  return (
    candidates.find((existing) => isSameTransaction(record, existing)) || null
  );
}

// The Mail script composes this exact shape from the Zelle sender and memo. Keep the match
// anchored so another sender or a longer memo that merely contains "gas" does not create a pair.
function isHyeonGasZelle(description) {
  return /^zelle\s+(?:payment\s+)?from\s+hyeon m yang\s*\/\s*gas$/i.test(
    String(description || "").trim(),
  );
}

async function resolveOrdinal(candidate, allowDuplicate) {
  if (!allowDuplicate) return 0;
  for (let ordinal = 0; ordinal < 50; ordinal++) {
    const id = deriveTransactionId(candidate, ordinal);
    const exists = await Transaction.existsAcross({ tellerTransactionId: id });
    if (!exists) return ordinal;
  }
  throw new Error("Too many identical transactions on the same day");
}

/**
 * POST /api/ingest/transaction
 *
 * Body: a single transaction object, or an array of them, in either of two spellings.
 *
 * The ledger's own:
 *   { amount, date, description, notes?, time?, cardLast4?, transactionType?, paymentMethod?,
 *     category?, purchaseCategory?, points?, needToBePaidback?, allowDuplicate? }
 *
 * Or the names an iOS Shortcut already has for the values it parsed out of a bank alert, which it
 * can then send without a renaming step:
 *   { "DateText": "Jul 29, 2026", "Amount": 168.00,
 *     "Merchant": "WWW.SWAN-DIVEPILATES", "Last4": "8923" }
 *
 * Both are normalised to one shape by normalizeIngestInput() in services/manualTransaction.js; a
 * lowercase key always wins if both are present. Everything absent is derived: `Last4` becomes the
 * payment method, which fixes the amount's sign and its points; the description picks the category.
 */
exports.ingestTransactions = async (req, res) => {
  try {
    const body = req.body;
    const items = Array.isArray(body) ? body : [body];

    console.log("items", JSON.stringify(items, null, 2));

    if (
      items.length === 0 ||
      (items.length === 1 && (!items[0] || typeof items[0] !== "object"))
    ) {
      return res.status(400).json({
        message: "Send a transaction object, or an array of them.",
        example: {
          amount: 37.57,
          description: "Zelle payment from HYEON M YANG",
          date: "2026-07-25",
          notes: "gas",
        },
      });
    }
    if (items.length > MAX_BATCH) {
      return res.status(400).json({
        message: `Too many transactions (${items.length}; max ${MAX_BATCH}).`,
      });
    }

    // Whose ledger these rows belong to. Fixed to MINID rather than read from the payload: the
    // ingest credential is create-only and lives on a phone, so letting a request name its own
    // userId would let whoever holds that token write into anybody's ledger. One person posts here.
    //
    // Fails closed for the same reason the token checks do — a row with no owner is invisible in
    // every view that filters by user, so it would look like the transaction was simply lost.
    const userId = process.env.MINID;
    if (!userId) {
      console.error("MINID is not set — refusing to write rows with no owner");
      return res
        .status(503)
        .json({ error: "Server is not configured for this request" });
    }

    const saved = [];
    const duplicates = [];
    const errors = [];

    // Parsed once per request, and passed to BOTH buildManualTransaction calls below. The second
    // one re-derives the whole record for the duplicate path, so options that differ between the two
    // would resolve a retried duplicate onto a different card than the original.
    const cardLast4Map = parseCardLast4Map(process.env.CARD_LAST4_MAP);
    const cardCategoryMap = parseCardLast4Map(process.env.CARD_CATEGORY_MAP);

    for (const [index, item] of items.entries()) {
      let records;
      try {
        const buildOptions = {
          userId,
          returnIdForMonth,
          source: "phone",
          cardLast4Map,
          cardCategoryMap,
        };
        const base = buildManualTransaction(item, buildOptions);
        const ordinal = await resolveOrdinal(
          {
            date: base.date,
            amount: base.amount,
            description: base.description,
            paymentMethod: base.paymentMethod,
          },
          Boolean(item && item.allowDuplicate),
        );
        const record =
          ordinal === 0
            ? base
            : buildManualTransaction(item, { ...buildOptions, ordinal });

        records = [record];
        if (isHyeonGasZelle(record.description)) {
          record.category = "fuel";
          record.purchaseCategory = ["fuel"];

          records.push(
            buildManualTransaction(
              {
                amount: Math.abs(record.amount),
                date: record.date,
                time: record.time,
                description: "Gas expense for HYEON M YANG (Zelle memo: gas)",
                transactionType: "expense",
                paymentMethod: record.paymentMethod,
                cardLast4: record.cardLast4,
                category: "fuel",
                purchaseCategory: ["fuel"],
              },
              { ...buildOptions, ordinal },
            ),
          );
        }
      } catch (e) {
        // Validation failures are the sender's to fix, not a 500.
        errors.push({ index, message: e.message });
        continue;
      }

      for (const record of records) {
        // Leave existing rows alone so retries never overwrite edits made in the ledger. The
        // explicit allowDuplicate option still permits a genuinely repeated incoming transaction.
        if (!(item && item.allowDuplicate)) {
          const existing = await findDuplicate(record);
          if (existing) {
            duplicates.push({ index, transaction: existing });
            continue;
          }
        }

        // Upsert on the derived id so a retry is safe. Keep reviewed insert-only so retries never
        // undo a user's review state.
        const { reviewed, ...mutable } = record;
        const result = await Transaction.secondary().findOneAndUpdate(
          { tellerTransactionId: record.tellerTransactionId },
          { $set: mutable, $setOnInsert: { reviewed } },
          {
            upsert: true,
            new: true,
            setDefaultsOnInsert: true,
            rawResult: true,
          },
        );
        const doc = result.value || result;
        const created = Boolean(
          result.lastErrorObject && result.lastErrorObject.upserted,
        );
        saved.push({ created, transaction: doc });
      }
    }

    // Never log the payload's amounts or descriptions — this runs on a hosted log stream.
    console.log(
      `[POST /ingest/transaction] received=${items.length} ` +
        `saved=${saved.length} created=${saved.filter((s) => s.created).length} ` +
        `duplicates=${duplicates.length} errors=${errors.length}`,
    );

    // Only a genuine failure is a 400. A payload that was already logged asked for nothing to
    // change and nothing changed, which is the outcome it wanted — reporting that as an error
    // would train whoever sent it to ignore errors.
    if (saved.length === 0 && duplicates.length === 0) {
      return res.status(400).json({ message: "Nothing was saved.", errors });
    }

    const parts = [];
    if (saved.length) parts.push(`Saved ${saved.length} transaction(s).`);
    if (duplicates.length) parts.push(`${duplicates.length} already logged.`);

    res.status(saved.length > 0 ? 201 : 200).json({
      message: parts.join(" "),
      created: saved.filter((s) => s.created).length,
      updated: saved.filter((s) => !s.created).length,
      duplicates: duplicates.length,
      transactions: saved.map((s) => s.transaction),
      ...(duplicates.length
        ? { duplicateOf: duplicates.map((d) => d.transaction) }
        : {}),
      ...(errors.length ? { errors } : {}),
    });
  } catch (err) {
    console.error("Error ingesting transactions:", err);
    res.status(500).json({ message: err.message });
  }
};
