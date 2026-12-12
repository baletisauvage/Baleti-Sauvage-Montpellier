function validHttpUrl(value) {
  try {
    const u = new URL(value);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      !!u.hostname &&
      !u.username &&
      !u.password
    );
  } catch {
    return false;
  }
}

function cleanLinks(v) {
  return Array.isArray(v)
    ? v
        .slice(0, 50)
        .map((x) => ({
          title: String(x?.title || "")
            .trim()
            .slice(0, 120),
          url: String(x?.url || "")
            .trim()
            .slice(0, 1e3),
        }))
        .filter((x) => x.title && /^https?:\/\//i.test(x.url))
    : [];
}

function validEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254;
}
function normalizePhone(v) {
  let n = String(v || "").replace(/[\s.()-]/g, "");
  if (/^\+33[1-9]\d{8}$/.test(n)) n = "0" + n.slice(3);
  return /^0[1-9]\d{8}$/.test(n) ? n : "";
}
function coordsOK(lat, lng) {
  return (
    lat !== null &&
    lat !== undefined &&
    lat !== "" &&
    lng !== null &&
    lng !== undefined &&
    lng !== "" &&
    Number.isFinite(Number(lat)) &&
    Number.isFinite(Number(lng)) &&
    Math.abs(Number(lat)) <= 90 &&
    Math.abs(Number(lng)) <= 180
  );
}

export { validHttpUrl, cleanLinks, validEmail, normalizePhone, coordsOK };
