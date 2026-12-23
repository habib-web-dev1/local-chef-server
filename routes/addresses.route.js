const express = require("express");
const { changeBook } = require("../delivery");

module.exports = ({ verifyToken, getDb }) => {
  const router = express.Router();
  router.use(verifyToken, (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });

  const read = uid => getDb().addressBooks.findOne({ _id: uid }, { projection: { _id: 0 } });
  router.get("/", async (req, res) => {
    res.send(await read(req.user.uid) || { entries: [], version: 0 });
  });
  router.patch("/", async (req, res) => {
    const uid = req.user.uid;
    const conflict = () => res.status(409).send({ message: "Your address book changed. Refresh before saving." });
    const { entries, version } = await read(uid) || { entries: [], version: 0 };
    if (req.body?.version !== version) return conflict();
    try {
      const book = { entries: changeBook(entries, req.body), version: version + 1 };
      const result = await getDb().addressBooks.updateOne({ _id: uid, version }, { $set: book }, { upsert: version === 0 });
      if (!result.matchedCount && !result.upsertedCount) return conflict();
      res.send(book);
    } catch (error) {
      if (error.code === 11000) return conflict();
      if (error instanceof RangeError) return res.status(400).send({ message: error.message });
      throw error;
    }
  });
  return router;
};
