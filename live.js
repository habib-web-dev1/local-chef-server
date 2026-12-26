// A short authenticated stream can be reopened on a different serverless instance.
// Only invalidation hints cross this connection. All reads still use authorized routes.
module.exports = getDb => async (req, res) => {
  const { uid, role } = req.dbUser;
  const watch = getDb().notifications.watch([{ $match: {
    operationType: "insert", "fullDocument.uid": uid,
    "fullDocument.audience": { $in: ["personal", role] },
  } }], { maxAwaitTimeMS: 2000 });
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "private, no-store, no-transform",
    "X-Accel-Buffering": "no" });
  res.write(": connected\n\n");
  const stop = () => watch.close().catch(() => {});
  res.once("close", stop);
  const timeout = setTimeout(stop, 45000);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 10000);
  try {
    for await (const event of watch) {
      if (res.destroyed) break;
      res.write("data: " + JSON.stringify(event.fullDocument.category) + "\n\n");
    }
  } catch (err) {
    if (!res.destroyed && !watch.closed) console.error("Live updates unavailable", err.code);
  } finally {
    clearTimeout(timeout);
    clearInterval(heartbeat);
    res.off("close", stop);
    await stop();
    res.end();
  }
};
