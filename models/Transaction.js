const mongoose = require("mongoose");
const connectDB = require("../config/db");

const transactionSchema = new mongoose.Schema(
  {
    // User and Identification
    userId: {
      type: String,
      required: true,
    },
    tellerTransactionId: {
      type: String,
      required: false,
    },
    // Where the row came from. The id field above is still the dedupe key for every source —
    // renaming it would mean a migration across every consumer — so this records provenance
    // explicitly now that transactions arrive from more than one place.
    source: {
      type: String,
      enum: ["teller", "manual", "phone", "csv"],
      required: false,
    },

    // Date Information
    year: {
      type: Number,
      required: false,
    },
    month: {
      type: Number,
      required: true,
      min: 1,
      max: 12,
    },
    day: {
      type: Number,
      required: true,
      min: 1,
      max: 31,
    },
    date: {
      type: String,
      required: true,
    },
    // Clock time as a bank alert email printed it, verbatim (e.g. "8:51 PM ET"). Kept as a string
    // rather than folded into a Date: converting needs both the alert's zone and the reader's, and a
    // wrong guess silently moves a late-evening purchase onto the neighbouring day. Empty for every
    // row that did not come from an alert — the bank feed reports a date only.
    time: {
      type: String,
      default: "",
    },

    // Transaction Details
    description: {
      type: String,
      required: false,
    },
    amount: {
      type: Number,
      required: true,
    },
    category: {
      type: String,
      enum: [
        "fuel",
        "personal",
        "parents-monthly",
        "parents-not monthly",
        "bill",
        "emergency",
        "travel",
        "offering",
        "doctors",
        "automobile",
        "korea",
        "business",
        "misc",
        "payroll",
        "",
      ],
      required: false,
    },
    purchaseCategory: {
      type: [String],
      enum: [
        "groceries",
        "amazon",
        "dining",
        "gift",
        "gift card",
        "birthday gift",
        "wedding gift",
        "health",
        "flight",
        "hotel",
        "drugstore",
        "lyft",
        "travel",
        "international",
        "fuel",
      ],
      default: [],
    },

    // Payment Information
    paymentMethod: {
      type: String,
      required: false,
    },
    // Last four of the card as printed in the alert that produced this row. Resolving it to a
    // canonical paymentMethod is services/manualTransaction.js's job; this only records what the bank
    // said, so a mis-mapped card can be found later instead of surfacing as an unexplained total.
    cardLast4: {
      type: String,
      default: "",
    },
    points: {
      type: Number,
      default: 0,
    },
    transactionType: {
      type: String,
      enum: ["income", "expense"],
      required: true,
    },

    // Return Information
    returnId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Return",
      default: null,
    },
    returned: {
      type: Boolean,
      default: false,
    },

    // Additional Information
    //
    // Whether a person has actually looked at this row. Alert-sourced rows arrive with a category
    // guessed from the merchant and no human involved, so this marks the queue of what still needs
    // checking. Written once when the row is created and never overwritten by a re-post — see the
    // $setOnInsert in ingestController.
    reviewed: {
      type: Boolean,
      default: false,
    },
    needToBePaidback: {
      type: Boolean,
      default: false,
    },
    notes: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
  },
);

const Transaction = mongoose.model("Transaction", transactionSchema);
let secondaryTransactionModel = null;
connectDB.registerTransactionModel((connection) => {
  secondaryTransactionModel =
    connection.models.Transaction ||
    connection.model("Transaction", transactionSchema);
});

Transaction.secondary = () => {
  // Resolve lazily as well as through the registration callback. This covers modules that were
  // loaded before connectDB completed and guarantees the model belongs to the live second pool.
  if (!secondaryTransactionModel) {
    const connection = connectDB.getTransactionsConnection();
    secondaryTransactionModel =
      connection.models.Transaction ||
      connection.model("Transaction", transactionSchema);
  }
  if (
    !secondaryTransactionModel ||
    secondaryTransactionModel.db.readyState !== 1
  ) {
    throw new Error(
      "Transaction MongoDB cluster is not connected; verify MONGODB2_URI",
    );
  }
  return secondaryTransactionModel;
};
Transaction.findAcross = async (filter = {}, projection, options = {}) => {
  const [primary, secondary] = await Promise.all([
    Transaction.find(filter, projection, options).lean(),
    Transaction.secondary().find(filter, projection, options).lean(),
  ]);
  return [...primary, ...secondary];
};
Transaction.findOneAcross = async (filter = {}) => {
  const primary = await Transaction.findOne(filter).lean();
  if (primary) return primary;
  return Transaction.secondary().findOne(filter).lean();
};
Transaction.existsAcross = async (filter = {}) =>
  Boolean(await Transaction.findOneAcross(filter));
Transaction.createOnSecondary = async (document) => {
  return Transaction.secondary().create(document);
};
Transaction.insertManyOnSecondary = async (documents, options) => {
  return Transaction.secondary().insertMany(documents, options);
};
Transaction.findByIdsAcross = async (ids) =>
  Transaction.findAcross({ _id: { $in: ids } });

module.exports = Transaction;
