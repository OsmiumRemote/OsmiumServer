import https from "node:https";

const provinces = new Map(Object.entries({
  北京: "BJ", 天津: "TJ", 河北: "HE", 山西: "SX", 内蒙古: "NM", 辽宁: "LN", 吉林: "JL", 黑龙江: "HL",
  上海: "SH", 江苏: "JS", 浙江: "ZJ", 安徽: "AH", 福建: "FJ", 江西: "JX", 山东: "SD", 河南: "HA",
  湖北: "HB", 湖南: "HN", 广东: "GD", 广西: "GX", 海南: "HI", 重庆: "CQ", 四川: "SC", 贵州: "GZ",
  云南: "YN", 西藏: "XZ", 陕西: "SN", 甘肃: "GS", 青海: "QH", 宁夏: "NX", 新疆: "XJ"
}));
const nonMainland = new Map([["香港", "HK"], ["澳门", "MO"], ["澳門", "MO"], ["台湾", "TW"], ["臺灣", "TW"]]);
const municipalities = new Set(["北京", "上海", "天津", "重庆"]);
const providers = [
  { name: "ip9", url: "https://ip9.com.cn/get?ip=", weight: 2 },
  { name: "i5p", url: "https://www.i5p.com/api/ip?ip=", weight: 2 },
  { name: "pconline", url: "https://whois.pconline.com.cn/ipJson.jsp?json=true&ip=", weight: 2 },
  { name: "myipdns", url: "https://api.myipdns.com/?lang=cn&ip=", weight: 1 }
];

function place(value) {
  if (typeof value !== "string" || value.length > 48 || !/^[\p{L}\p{M} .'-]+$/u.test(value)) return "";
  const trimmed = value.trim();
  return /^(?:未知|内网|局域网|其他|unknown|none|null|中国|CN|-)$/i.test(trimmed) ? "" : trimmed;
}

function normalize(row) {
  let region = place(row.region).replace(/(?:省|市|特别行政区|(?:壮族|回族|维吾尔)?自治区)$/, "");
  let city = place(row.city).replace(/市$/, "");
  const special = nonMainland.get(region) ?? nonMainland.get(city);
  const country = special || row.country || (provinces.has(region) ? "CN" : "");
  if (!/^[A-Z]{2}$/.test(country) || ["ZZ", "XX"].includes(country)) return null;
  if (country === "CN") {
    if (!provinces.has(region)) {
      region = [...provinces].find(([, code]) => code === row.regionCode)?.[0] || "";
    }
    if (municipalities.has(region)) city = region;
    if (!region) city = "";
  }
  return { ...row, country, region, city };
}

function parseLocation(provider, ip, body) {
  const data = provider.name === "ip9" || provider.name === "i5p" ? body?.data : body;
  if (!data || data.ip !== ip) return null;
  if (provider.name === "ip9" && body.ret !== 200 || provider.name === "i5p" && body.code !== 0 ||
      provider.name === "pconline" && data.err) return null;
  const code = data.ip_country_code ?? data.country_code;
  const row = normalize({
    weight: provider.weight,
    country: typeof code === "string" ? code.toUpperCase() : "",
    region: data.province ?? data.prov ?? data.pro ?? data.region,
    city: data.city,
    lat: Number.parseFloat(data.lat ?? data.latitude),
    lon: Number.parseFloat(data.lng ?? data.longitude)
  });
  if (!row) return null;
  if (!Number.isFinite(row.lat) || !Number.isFinite(row.lon) || Math.abs(row.lat) > 90 ||
      Math.abs(row.lon) > 180 || row.country === "CN" && (row.lat < 17 || row.lat > 54 || row.lon < 73 || row.lon > 136)) {
    row.lat = row.lon = undefined;
  }
  return row;
}

function winner(rows, field, fallback) {
  const scores = new Map();
  for (const row of rows) {
    const key = row[field];
    if (!key) continue;
    const tally = scores.get(key) ?? { key, score: 0, count: 0 };
    tally.score += row.weight;
    tally.count++;
    scores.set(key, tally);
  }
  const [first, second] = [...scores.values()].sort((a, b) => b.score - a.score);
  return first && first.count >= 2 && first.score > (second?.score ?? 0) ? first.key : fallback;
}

function combine(local, replies) {
  const base = normalize({ ...local, weight: 2 });
  const rows = [base, ...replies].filter(Boolean);
  const country = winner(rows, "country", base?.country);
  if (!country) return local;
  const sameCountry = country === base?.country;
  const national = rows.filter(row => row.country === country);
  const region = winner(national, "region", sameCountry ? base.region : "");
  const sameRegion = sameCountry && region === base.region;
  const regional = national.filter(row => row.region === region);
  const city = winner(regional, "city", sameRegion ? base.city : "");
  if (sameRegion && city === base.city) return local;
  const point = regional.find(row => row.city === city && Number.isFinite(row.lat) && Number.isFinite(row.lon));
  return { country, region: region || country, regionCode: country === "CN" ? provinces.get(region) : undefined,
    city, isp: local.isp, asn: local.asn, lat: point?.lat, lon: point?.lon };
}

function requestLocation(provider, ip, signal) {
  return new Promise((resolve, reject) => {
    const req = https.get(provider.url + encodeURIComponent(ip), {
      family: 4, signal, maxHeaderSize: 16384,
      headers: { "User-Agent": "OsmiumServer/1.0", Accept: "application/json", "Accept-Encoding": "identity" }
    }, response => {
      if (response.statusCode !== 200 || Number(response.headers["content-length"]) > 8192) {
        response.destroy();
        reject(Object.assign(new Error("geo response rejected"), { status: response.statusCode }));
        return;
      }
      const chunks = [];
      let length = 0;
      response.on("error", reject);
      response.on("data", chunk => {
        length += chunk.length;
        if (length > 8192) response.destroy(new Error("geo size limit"));
        else chunks.push(chunk);
      });
      response.on("end", () => {
        try {
          const encoding = provider.name === "pconline" ? "gb18030" : "utf-8";
          resolve(JSON.parse(new TextDecoder(encoding, { fatal: true }).decode(Buffer.concat(chunks))));
        } catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
  });
}

export class RelayGeoIndex {
  cache = new Map();
  pending = new Set();
  queue = new Set();
  lastStart = [];
  blockedUntil = new Map();
  failures = new Map();
  nextSlowProvider = 0;
  stopped = false;
  controller = new AbortController();

  constructor(local, isPublic, clock = Date.now, request) {
    this.local = local;
    this.isPublic = isPublic;
    this.clock = clock;
    this.request = request;
    this.configure({});
  }

  configure(weights) {
    this.sources = providers.map(source => ({ ...source, weight: weights[source.name] ?? source.weight }))
      .filter(source => source.weight > 0);
    this.epoch = (this.epoch ?? 0) + 1;
    this.cache.clear();
  }

  get(ip) {
    const entry = this.cache.get(ip);
    if (!entry) return undefined;
    if (entry.expires <= this.clock()) {
      this.cache.delete(ip);
      return undefined;
    }
    return entry.value;
  }

  warm(ip) {
    if (this.stopped || !this.isPublic(ip) || this.get(ip) || this.pending.has(ip) ||
        this.queue.has(ip) || this.queue.size >= 256) return;
    this.queue.add(ip);
    this.drain();
  }

  drain() {
    if (this.stopped || this.timer || !this.queue.size) return;
    const now = this.clock();
    while (this.lastStart.length && this.lastStart[0] <= now - 60_000) this.lastStart.shift();
    while (this.queue.size && this.pending.size < 6 && this.lastStart.length < 54) {
      const ip = this.queue.values().next().value;
      this.queue.delete(ip);
      this.pending.add(ip);
      this.lastStart.push(now);
      void this.resolveLocation(ip).catch(() => {}).finally(() => {
        this.pending.delete(ip);
        this.drain();
      });
    }
    if (this.queue.size && this.lastStart.length >= 54) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.drain();
      }, Math.max(1, this.lastStart[0] + 60_000 - now)).unref();
    }
  }

  async resolveLocation(ip) {
    const start = this.clock();
    const local = this.local(ip);
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(2800)]);
    const epoch = this.epoch;
    const sources = this.sources.filter(source => {
      if ((this.blockedUntil.get(source.name) ?? 0) > start) return false;
      if (source.name !== "myipdns") return true;
      if (start < this.nextSlowProvider) return false;
      this.nextSlowProvider = start + 1100;
      return true;
    });
    const responses = await Promise.all(sources.map(async source => {
      try {
        const row = parseLocation(source, ip, await (this.request ?? requestLocation)(source, ip, signal));
        if (!row) throw new Error("invalid geo result");
        this.failures.delete(source.name);
        return row;
      } catch (error) {
        const failures = (this.failures.get(source.name) ?? 0) + 1;
        this.failures.set(source.name, failures);
        if (error?.status === 429 || failures >= 3) this.blockedUntil.set(source.name, this.clock() + 60_000);
        return null;
      }
    }));
    if (this.stopped || this.epoch !== epoch) return;
    const replies = responses.filter(Boolean);
    const value = combine(local, replies);
    const expires = this.clock() + (replies.length >= 2 ? 12 * 3600_000 : 5 * 60_000);
    this.cache.set(ip, { value, expires });
    if (this.cache.size > 8192) this.cache.delete(this.cache.keys().next().value);
  }

  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.queue.clear();
    this.cache.clear();
    this.controller.abort();
  }
}
