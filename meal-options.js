const { zones } = require("./delivery");
function check(ok, message) {
  if (!ok) throw new RangeError(message);
}

function amount(value, max, decimals = 0) {
  check(["number", "string"].includes(typeof value) && String(value).trim() &&
    Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= max &&
    Number(Number(value).toFixed(decimals)) === Number(value), "Invalid price, fee, stock or discount.");
  return Number(value);
}

function mealFields(body, current) {
  const fields = {};
  if ("deliveryZones" in body) fields.deliveryZones = zones(body.deliveryZones);
  for (const key of ["foodName", "category", "description", "portion", "estimatedDeliveryTime", "cuisine"]) {
    if (!(key in body)) continue;
    const value = body[key];
    check(typeof value === "string" && value.length <= (key === "description" ? 5000 : 200),
      "Invalid " + key);
    fields[key] = value.trim();
  }
  for (const key of ["ingredients", "dietaryPreferences", "allergens"]) {
    if (!(key in body)) continue;
    const list = body[key];
    check(Array.isArray(list) && list.length <= 100 &&
      list.every(item => typeof item === "string" && item.length <= 150), "Invalid " + key);
    fields[key] = [...new Set(list.map(item => item.trim()).filter(Boolean))];
  }
  if (!current || "price" in body || "listPrice" in body || "discountPercent" in body) {
    const base = amount(body.listPrice ?? body.price ?? current?.listPrice ?? current?.price, 99999, 2);
    const discount = amount(body.discountPercent ?? current?.discountPercent ?? 0, 99);
    const cents = Math.round(Math.round(base * 100) * (100 - discount) / 100);
    check(cents >= 50, "The discounted price must be at least $0.50.");
    // Existing reads, sort and price filters use the amount a customer pays.
    Object.assign(fields, { listPrice: base, discountPercent: discount, price: cents / 100 });
  }
  if ("deliveryFee" in body) fields.deliveryFee = amount(body.deliveryFee, 9999, 2);
  if ("stock" in body) fields.stock = body.stock === null ? null : amount(body.stock, 1000000);
  if ("photos" in body || "foodImage" in body) {
    const photos = body.photos ?? [body.foodImage, ...(current?.photos?.slice(1) ?? [])];
    check(Array.isArray(photos) && photos.length > 0 && photos.length <= 6 &&
      photos.every(url => typeof url === "string" && url.length <= 2048 &&
        URL.canParse(url) && new URL(url).protocol === "https:"), "Provide one to six HTTPS photos.");
    fields.photos = [...new Set(photos)];
    fields.foodImage = fields.photos[0];
  }
  if (!current) {
    check(fields.foodName && fields.foodImage && fields.category, "Meal name, category and photo are required.");
  }
  return fields;
}

function orderAmounts(meal, quantity) {
  const unit = Math.round(meal.price * 100);
  const fee = Math.round((meal.deliveryFee ?? 0) * 100);
  const total = unit * quantity + fee;
  check(Number.isSafeInteger(total) && total >= 50 && total <= 99999999, "Order total is out of range.");
  return { unitPrice: unit / 100, deliveryFee: fee / 100, discountPercent: meal.discountPercent ?? 0,
    listPrice: meal.listPrice ?? meal.price, totalPrice: total / 100 };
}

module.exports = { mealFields, orderAmounts };
