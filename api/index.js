const { server, initializationPromise } = require("../backend/server");

module.exports = async function handler(req, res) {
  try {
    await initializationPromise;
    await new Promise((resolve, reject) => {
      const finish = () => {
        res.removeListener("finish", finish);
        res.removeListener("close", finish);
        resolve();
      };
      res.once("finish", finish);
      res.once("close", finish);
      try {
        server.emit("request", req, res);
      } catch (error) {
        res.removeListener("finish", finish);
        res.removeListener("close", finish);
        reject(error);
      }
    });
  } catch (error) {
    console.error("Vercel API request failed:", error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Could not connect to Supabase." }));
    }
  }
};
