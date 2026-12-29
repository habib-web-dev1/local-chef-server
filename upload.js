const express = require("express");

function matches(bytes, mime) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return false;
  if (mime === "image/jpeg") return bytes.subarray(0,3).toString("hex") === "ffd8ff";
  if (mime === "image/png") return bytes.subarray(0,8).toString("hex") === "89504e470d0a1a0a";
  return mime === "image/webp" && bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WEBP";
}

function upload({ verifyToken, getDb }, request = fetch) {
  return [verifyToken, express.raw({ type: "image/*", limit: "3mb" }), async (req,res) => {
    const mime = req.get("content-type");
    if (!matches(req.body, mime)) return res.status(400).send({ message: "Choose a JPEG, PNG or WebP photo." });
    if (!process.env.IMAGE_HOSTING_KEY) return res.sendStatus(503);
    const hour = Math.floor(Date.now()/3600000);
    const usage = await getDb().uploadUsage.findOneAndUpdate(
      { _id: req.user.uid + ":" + hour },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((hour+2)*3600000) } },
      { upsert: true, returnDocument: "after" });
    if (usage.count > (req.dbUser.role === "chef" ? 60 : 10)) {
      return res.status(429).send({ message: "Upload limit reached. Try again next hour." });
    }
    const form = new FormData();
    form.append("key", process.env.IMAGE_HOSTING_KEY);
    form.append("image", new Blob([req.body], { type: mime }), "photo." + mime.split("/")[1]);
    try {
      const response = await request("https://api.imgbb.com/1/upload", {
        method: "POST", body: form, signal: AbortSignal.timeout(30000), redirect: "error",
      });
      const result = await response.json();
      const url = result.data?.display_url;
      if (response.ok && result.success && typeof url === "string" && new URL(url).protocol === "https:") {
        return res.send({ url });
      }
    } catch { /* Provider responses may contain sensitive information. */ }
    res.status(502).send({ message: "Could not upload the photo. Try again." });
  }];
}
module.exports = { upload, matches };
