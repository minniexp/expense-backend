const mongoose = require("mongoose");

let transactionsConnection;
const transactionModels = new Set();

const connectDB = async () => {
  try {
    console.info("[mongodb] Connecting primary cluster (MONGODB_URI)...");
    await mongoose.connect(process.env.MONGODB_URI);
    console.info(
      `[mongodb] Primary cluster connected (readyState=${mongoose.connection.readyState}).`,
    );
    if (!process.env.MONGODB2_URI) {
      console.error(
        "[mongodb] Transaction cluster unavailable: MONGODB2_URI is not configured. User sign-in and primary-cluster routes remain available; transaction reads/writes requiring cluster two will return an error.",
      );
      return;
    }
    try {
      transactionsConnection = mongoose.createConnection(
        process.env.MONGODB2_URI,
      );
      await transactionsConnection.asPromise();
      for (const register of transactionModels)
        register(transactionsConnection);
      console.info(
        `[mongodb] Transaction cluster connected (MONGODB2_URI, readyState=${transactionsConnection.readyState}).`,
      );
    } catch (err) {
      transactionsConnection = null;
      console.error(
        "[mongodb] Transaction cluster connection failed. User sign-in and primary-cluster routes remain available; transaction operations requiring cluster two will return an error:",
        err.message,
      );
    }
  } catch (err) {
    console.error("[mongodb] Cluster connection failed:", err.message);
    process.exit(1);
  }
};

connectDB.getTransactionsConnection = () => {
  if (!transactionsConnection || transactionsConnection.readyState !== 1) {
    throw new Error("Transaction MongoDB cluster is not connected");
  }
  return transactionsConnection;
};
connectDB.registerTransactionModel = (register) => {
  transactionModels.add(register);
  if (transactionsConnection) register(transactionsConnection);
};

module.exports = connectDB;
