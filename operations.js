const { requireRole } = require("./auth");
const { randomUUID } = require("node:crypto");

const browserTypes = ["render", "runtime", "promise", "chunk", "worker"];
const pages = ["home", "menu", "kitchens", "checkout", "dashboard", "other"];
const services = new Set(["meals","users","orders","payment","reviews","admin","email","push","inbox","finance",
  "uploads","notifications","addresses","cart","favorites","rewards","live","maintenance"]);

// Keep only aggregate counters with fixed dimensions. Never store raw browser
// exceptions, request bodies, identifiers, URLs, or headers.
async function record(db, source, area, type) {
  const now = new Date();
  const day = now.toISOString().slice(0,10);
  await db.errorCounts.updateOne({ _id: [day,source,area,type].join(".") }, {
    $setOnInsert: { day, source, area, type, expiresAt: new Date(now.getTime()+30*86400000) },
    $max: { lastSeen: now }, $inc: { count: 1 },
  }, { upsert: true });
}

function protect(req,res,next) {
  res.set({
    "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer", "Cache-Control": "private, no-store",
    "X-Request-Id": randomUUID(),
  });
  next();
}

function operations(app, { verifyToken, getDb }) {
  // Bounded per-instance guard for anonymous telemetry. It does not affect orders.
  let minute = -1, reports = 0;
  app.post("/monitor/events", async (req,res) => {
    const { area, type } = req.body || {};
    if (!pages.includes(area) || !browserTypes.includes(type)) return res.sendStatus(400);
    const current = Math.floor(Date.now()/60000);
    if (minute !== current) { minute = current; reports = 0; }
    if (++reports > 120) return res.sendStatus(429);
    await record(getDb(), "browser", area, type);
    res.sendStatus(204);
  });
  app.get("/monitor/summary", verifyToken, requireRole("admin"), async (_req,res) => {
    const since = new Date(Date.now() - 7*86400000);
    since.setUTCHours(0,0,0,0);
    const rows = await getDb().errorCounts.find({ lastSeen: { $gte: since } },
      { projection: { expiresAt: 0 } }).sort({ lastSeen: -1 }).toArray();
    res.send({ rows });
  });
  app.use((req,res,next) => {
    const area = req.path.split("/")[1];
    const end = res.end;
    res.end = function (...args) {
      res.end = end;
      if (res.statusCode < 500) return end.apply(res, args);
      const group = services.has(area) ? area : "other";
      console.error("API failure", res.getHeader("X-Request-Id"), group, res.statusCode);
      const saved = record(getDb(), "api", group, String(res.statusCode)).catch(() => {});
      // Bound telemetry latency even when the database is unavailable.
      const timer = setTimeout(finish, 500);
      let done = false;
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        end.apply(res,args);
      }
      saved.then(finish);
      return res;
    };
    next();
  });
}

function handleError(error, req, res, next) {
  if (res.headersSent) return next(error);
  const code = [400,401,403,404,409,413,415,429].includes(error.status) ? error.status : 500;
  res.status(code).send({ message: code >= 500 ? "Request failed. Please try again." : "Invalid request.",
    requestId: res.getHeader("X-Request-Id") });
}

module.exports = { protect, operations, handleError, record };
