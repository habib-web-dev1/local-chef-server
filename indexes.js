// Run once per environment with node indexes.js. Existing data and indexes stay intact.
const indexes = {
  users: [{ uid: 1 }, { email: 1 }, { role: 1, status: 1 }],
  meals: [{ status: 1, createdAt: -1, _id: -1 }, { "chef.uid": 1, createdAt: -1 }, { createdAt: -1, _id: -1 }],
  favorites: [{ userUid: 1, mealId: 1 }, { userEmail: 1, mealId: 1 }, { createdAt: -1 }],
  orders: [{ userUid: 1, createdAt: -1 }, { userEmail: 1, createdAt: -1 }, { chefUid: 1, createdAt: -1 },
    { chefEmail: 1, createdAt: -1 }, { checkoutId: 1, userUid: 1 }, { status: 1, createdAt: -1 }],
  reviews: [{ foodId: 1, createdAt: -1 }, { mealId: 1, createdAt: -1 }, { createdAt: -1 }],
  pushDevices: [{ uid: 1, updatedAt: -1 }],
  threads: [{ kind: 1, status: 1, updatedAt: -1 }],
};
async function ensure(db) {
  for (const [name, keys] of Object.entries(indexes)) {
    await db.collection(name).createIndexes(keys.map(key => ({ key })));
  }
  await db.collection("uploadUsage").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection("errorCounts").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
}
module.exports = { ensure };
if (require.main === module) {
  require("dotenv").config({ quiet: true });
  const client = new (require("mongodb").MongoClient)(process.env.DATABASE_URI);
  ensure(client.db("LocalChefBazaarDB")).then(() => console.log("Indexes ready"))
    .catch(e => { console.error(e.name, e.code); process.exitCode = 1; }).finally(() => client.close());
}
