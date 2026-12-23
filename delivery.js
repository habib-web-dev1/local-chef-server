const { ObjectId } = require("mongodb");

function text(value, max, name, required = false) {
  if (value == null && !required) return "";
  if (typeof value !== "string" || value.length > max || (required && !value.trim())) {
    throw new RangeError("Check " + name + " (maximum " + max + " characters).");
  }
  return value.trim();
}

const area = value => text(value, 80, "delivery area").replace(/\s+/g, " ");
function zones(values) {
  if (!Array.isArray(values) || values.length > 50) throw new RangeError("Enter up to 50 delivery areas.");
  const result = new Map();
  for (const value of values) {
    const name = area(value);
    if (!name || name.includes(",")) throw new RangeError("Enter each delivery area separately.");
    result.set(name.toLowerCase(), name);
  }
  return [...result.values()];
}

function destination(entry) {
  const phone = text(entry?.phone, 32, "phone number", true).replace(/[\s()-]/g, "");
  if (!/^\+?\d{7,15}$/.test(phone)) throw new RangeError("Enter a phone number with 7 to 15 digits.");
  return { address: text(entry.address, 480, "address", true), phone, zone: area(entry.zone),
    instructions: text(entry.instructions, 400, "delivery instructions") };
}

function shipping(body) {
  // Older clients submit a single address string. They still need a zone for restricted meals.
  if (body.delivery === undefined) return { shippingAddress: text(body.shippingAddress, 600, "address", true) };
  const delivery = destination(body.delivery);
  const requested = body.delivery.scheduledFor;
  if (requested != null && (typeof requested !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(requested) ||
    !Number.isFinite(Date.parse(requested)) || new Date(requested).toISOString() !== requested)) {
    throw new RangeError("Choose a valid delivery date and time.");
  }
  delivery.scheduledFor = requested || null;
  return { delivery, shippingAddress: delivery.address + " | Phone: " + delivery.phone };
}

function validateDelivery({ delivery }, meals, now = Date.now()) {
  if (delivery?.scheduledFor) {
    const delay = Date.parse(delivery.scheduledFor) - now;
    if (delay < 30 * 60000 || delay > 7 * 86400000) {
      throw new RangeError("Request delivery between 30 minutes and 7 days from now.");
    }
  }
  for (const meal of meals) {
    if (meal.deliveryZones?.length && !meal.deliveryZones.some(zone => zone.toLowerCase() === delivery?.zone.toLowerCase())) {
      throw new RangeError("Choose a supported delivery area for " + meal.foodName + ".");
    }
  }
}

// The first entry is the default. Return a new list so failed changes never mutate a saved book.
function changeBook(entries, { action, id, entry, makeDefault }) {
  if (!["add", "edit", "delete", "default"].includes(action)) throw new RangeError("Unknown address action.");
  const index = entries.findIndex(row => row.id === id);
  if (action !== "add" && index < 0) throw new RangeError("Address not found.");
  if (action === "add" && entries.length >= 10) throw new RangeError("You can save up to 10 addresses.");
  const rest = entries.filter((_, i) => i !== index);
  if (action === "delete") return rest;
  if (action === "default") return [entries[index], ...rest];
  const row = { id: action === "add" ? String(new ObjectId()) : id,
    label: text(entry?.label, 40, "address label", true), ...destination(entry) };
  if (makeDefault === true) return [row, ...(action === "add" ? entries : rest)];
  if (action === "add") return [...entries, row];
  return entries.map((item, i) => i === index ? row : item);
}

module.exports = { shipping, validateDelivery, zones, changeBook };
