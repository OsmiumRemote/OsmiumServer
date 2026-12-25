import https from "node:https";
import { isIP } from "node:net";

const provinces = new Map();
for (const [name, code, prefix, ...aliases] of [
  ["北京", "BJ", "11", "Beijing"], ["天津", "TJ", "12", "Tianjin"], ["河北", "HE", "13", "Hebei"],
  ["山西", "SX", "14", "Shanxi"], ["内蒙古", "NM", "15", "Inner Mongolia", "Nei Mongol"],
  ["辽宁", "LN", "21", "Liaoning"], ["吉林", "JL", "22", "Jilin"], ["黑龙江", "HL", "23", "Heilongjiang"],
  ["上海", "SH", "31", "Shanghai"], ["江苏", "JS", "32", "Jiangsu"], ["浙江", "ZJ", "33", "Zhejiang"],
  ["安徽", "AH", "34", "Anhui"], ["福建", "FJ", "35", "Fujian"], ["江西", "JX", "36", "Jiangxi"],
  ["山东", "SD", "37", "Shandong"], ["河南", "HA", "41", "Henan"], ["湖北", "HB", "42", "Hubei"],
  ["湖南", "HN", "43", "Hunan"], ["广东", "GD", "44", "Guangdong"], ["广西", "GX", "45", "Guangxi"],
  ["海南", "HI", "46", "Hainan"], ["重庆", "CQ", "50", "Chongqing"], ["四川", "SC", "51", "Sichuan"],
  ["贵州", "GZ", "52", "Guizhou"], ["云南", "YN", "53", "Yunnan"], ["西藏", "XZ", "54", "Tibet", "Xizang"],
  ["陕西", "SN", "61", "Shaanxi"], ["甘肃", "GS", "62", "Gansu"], ["青海", "QH", "63", "Qinghai"],
  ["宁夏", "NX", "64", "Ningxia"], ["新疆", "XJ", "65", "Xinjiang"]
]) {
  const province = { name, code, prefix };
  for (const key of [name, code, prefix, ...aliases]) provinces.set(key.toLowerCase(), province);
}
const nonMainland = new Map([["香港", "HK"], ["澳门", "MO"], ["澳門", "MO"], ["台湾", "TW"], ["臺灣", "TW"]]);
const municipalities = new Set(["北京", "上海", "天津", "重庆"]);
const countries = new Intl.DisplayNames("zh-CN", { type: "region", fallback: "none" });
const specialCountries = new Map([["HK", "中国香港"], ["MO", "中国澳门"], ["TW", "中国台湾"]]);
const translations = new Map(Object.entries({
  China: "中国", Guangzhou: "广州", Shenzhen: "深圳", Chengdu: "成都", Ziyang: "资阳",
  Hangzhou: "杭州", Zhuhai: "珠海", Huizhou: "惠州", Dongguan: "东莞", Foshan: "佛山",
  Mianyang: "绵阳", Meishan: "眉山", Panzhihua: "攀枝花", Wuhan: "武汉", Changsha: "长沙",
  Nanjing: "南京", Ningbo: "宁波", Suzhou: "苏州", Qingdao: "青岛", Jinan: "济南", Zhengzhou: "郑州",
  Shenyang: "沈阳", Xiamen: "厦门", Fuzhou: "福州", "Xi'an": "西安", Xian: "西安",
  "Hong Kong": "香港", Macau: "澳门", Macao: "澳门", Taiwan: "台湾", Taipei: "台北", Kaohsiung: "高雄",
  "Central and Western": "中西区", "Central and Western District": "中西区",
  "Eastern District": "东区", "North District": "北区", "Islands District": "离岛区",
  "New Territories": "新界", "Hong Kong Island": "香港岛", "Kowloon City District": "九龙城区",
  "Sha Tin District": "沙田区", "Tai Po District": "大埔区", "Tsuen Wan District": "荃湾区",
  "Tuen Mun District": "屯门区", "Wan Chai District": "湾仔区", "Yuen Long District": "元朗区",
  Kowloon: "九龙", "Kowloon City": "九龙城", "Kwai Tsing District": "葵青区",
  "Kwun Tong District": "观塘区", "Sha Tin": "沙田", "Sai Kung District": "西贡区",
  "Sham Shui Po": "深水埗", "Sham Shui Po District": "深水埗区", "Southern District": "南区",
  "Tsuen Wan": "荃湾", "Tuen Mun": "屯门", "Wan Chai": "湾仔", "Wong Tai Sin District": "黄大仙区",
  "Yau Tsim Mong District": "油尖旺区", "Our Lady of Carmo": "嘉模堂区",
  "United States": "美国", California: "加利福尼亚州", 加州: "加利福尼亚州", 加利福尼亚: "加利福尼亚州",
  "Los Angeles": "洛杉矶", "Mountain View": "山景城",
  "San Jose": "圣何塞", "San Francisco": "旧金山", Seattle: "西雅图", "New York": "纽约",
  Arizona: "亚利桑那州", Illinois: "伊利诺伊州", Louisiana: "路易斯安那州", Ohio: "俄亥俄州",
  "New Hampshire": "新罕布什尔州", "New Jersey": "新泽西州", "North Carolina": "北卡罗来纳州",
  Oregon: "俄勒冈州", Texas: "得克萨斯州", Utah: "犹他州", Virginia: "弗吉尼亚州",
  Ontario: "安大略省", Quebec: "魁北克省", "New South Wales": "新南威尔士州", Queensland: "昆士兰州",
  Northland: "北地大区", Tokyo: "东京", 东京都: "东京", Osaka: "大阪", Aichi: "爱知县", Kanagawa: "神奈川县",
  Chiba: "千叶县", Ehime: "爱媛县", Saitama: "埼玉县", Seoul: "首尔", Incheon: "仁川",
  Busan: "釜山", "Gangwon-do": "江原道", Singapore: "新加坡", "Kuala Lumpur": "吉隆坡",
  "Negeri Sembilan": "森美兰州", Penang: "槟城", Sarawak: "砂拉越州", Selangor: "雪兰莪州",
  Bangkok: "曼谷", "Chiang Mai": "清迈", "Chiang Rai": "清莱", "Udon Thani": "乌隆他尼",
  Hanoi: "河内", Jakarta: "雅加达", "West Java": "西爪哇省", Chittagong: "吉大港",
  "Dhaka Division": "达卡专区", Delhi: "德里", "National Capital Territory of Delhi": "德里国家首都辖区",
  Haryana: "哈里亚纳邦", Dubai: "迪拜", "Mecca Region": "麦加省", Istanbul: "伊斯坦布尔",
  "Addis Ababa": "亚的斯亚贝巴", "Moscow Oblast": "莫斯科州", "Primorskiy (Maritime) Kray": "滨海边疆区",
  Bucharest: "布加勒斯特", Vinnytsia: "文尼察", Mazovia: "马佐夫舍省", England: "英格兰",
  "Northern Ireland": "北爱尔兰", "North Holland": "北荷兰省", "North Rhine-Westphalia": "北莱茵-威斯特法伦州",
  Hesse: "黑森州", "Hauts-de-France": "上法兰西大区", Lazio: "拉齐奥大区", Lombardy: "伦巴第大区",
  "Balearic Islands": "巴利阿里群岛", Setúbal: "塞图巴尔", Bahia: "巴伊亚州",
  Antofagasta: "安托法加斯塔", Guayas: "瓜亚斯省", "São Paulo": "圣保罗", "Rio de Janeiro": "里约热内卢"
}).map(([key, value]) => [key.toLowerCase(), value]));

export function countryName(code) {
  return /^[A-Z]{2}$/.test(code) && !["XX", "ZZ"].includes(code)
    ? specialCountries.get(code) || countries.of(code) || "" : "";
}

export function placeName(value) {
  if (typeof value !== "string") return "";
  const text = value.trim().normalize("NFC");
  if (/^[A-Z]{2}$/.test(text)) return countryName(text) || text;
  const key = text.toLowerCase();
  return translations.get(key) ?? provinces.get(key)?.name ?? text;
}

export function locationName(geo, includeCountry = false) {
  const country = countryName(geo?.country);
  const parts = [includeCountry && country, placeName(geo?.region), placeName(geo?.city)].filter(Boolean);
  return [...new Set(parts)].join(" / ") || country;
}
const providers = [
  { name: "ip9", url: "https://ip9.com.cn/get?ip=", weight: 2 },
  { name: "i5p", url: "https://www.i5p.com/api/ip?ip=", weight: 2 },
  { name: "pconline", url: "https://whois.pconline.com.cn/ipJson.jsp?json=true&ip=", weight: 2 },
  { name: "myipdns", url: "https://api.myipdns.com/?lang=cn&ip=", weight: 1 }
];

function place(value) {
  if (typeof value !== "string" || value.length > 48 || !/^[\p{L}\p{M} .'-]+$/u.test(value)) return "";
  const trimmed = placeName(value);
  return /^(?:未知|内网|局域网|其他|unknown|none|null|中国|CN|-)$/i.test(trimmed) ? "" : trimmed;
}

function provinceOf(region, code) {
  return provinces.get(region.toLowerCase().replace(/ province$/, "")) ??
    provinces.get(String(code ?? "").toLowerCase().replace(/^cn-/, ""));
}

export function mainlandRegionCode(region, code) {
  return provinceOf(place(region).replace(/(?:省|市|(?:壮族|回族|维吾尔)?自治区)$/, ""), code)?.code ?? "";
}

function normalize(row) {
  let region = place(row.region).replace(/(?:省|市|特别行政区|(?:壮族|回族|维吾尔)?自治区)$/, "");
  let city = place(row.city).replace(/市$/, "");
  const special = nonMainland.get(region) ?? nonMainland.get(city);
  const province = provinceOf(region, row.regionCode);
  const country = special || row.country || (province ? "CN" : "");
  if (!/^[A-Z]{2}$/.test(country) || ["ZZ", "XX"].includes(country)) return null;
  if (country === "CN") {
    region = province?.name ?? region;
    if (municipalities.has(region)) city = region;
  }
  return { ...row, country, region, city };
}

function canonicalIp(value) {
  if (typeof value !== "string" || value.length > 45 || value.includes("%")) return "";
  if (isIP(value) === 4) return value;
  if (isIP(value) !== 6) return "";
  const normalized = new URL("http://[" + value + "]/").hostname.slice(1, -1);
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(normalized);
  if (!mapped) return normalized;
  const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
}

function providerName(value) {
  if (typeof value !== "string") return "";
  const text = value.trim().replace(/\s+/g, " ");
  if (!text || text === "0" || text.length > 96 || /[\p{Cc}\p{Cf}<>]/u.test(text)) return "";
  if (/chinanet|china telecom|电信/i.test(text)) return "中国电信";
  if (/cmnet|china ?mobile|移动/i.test(text)) return "中国移动";
  if (/unicom|联通/i.test(text)) return "中国联通";
  return text;
}

function parseLocation(provider, ip, body) {
  const data = provider.name === "ip9" || provider.name === "i5p" ? body?.data : body;
  if (!data || canonicalIp(data.ip) !== ip) return null;
  if (provider.name === "ip9" && body.ret !== 200 || provider.name === "i5p" && body.code !== 0 ||
      provider.name === "pconline" && data.err) return null;
  const code = data.ip_country_code ?? data.country_code;
  const asn = Number(String(data.asn ?? "").replace(/^AS/i, ""));
  const row = normalize({
    weight: provider.weight,
    isp: providerName(data.isp) || providerName(data.as_name),
    asn: Number.isSafeInteger(asn) && asn > 0 && asn <= 4_294_967_295 ? asn : undefined,
    country: typeof code === "string" ? code.toUpperCase() : data.country === "中国" ? "CN" : "",
    region: data.province ?? data.prov ?? data.pro ?? data.region,
    city: data.city,
    lat: Number.parseFloat(data.lat ?? data.latitude),
    lon: Number.parseFloat(data.lng ?? data.longitude)
  });
  if (!row) return null;
  if (provider.name === "pconline" && row.country === "CN" && row.city) {
    const prefix = provinces.get(row.region)?.prefix;
    const cityCode = String(data.cityCode ?? "");
    row.codedCity = Boolean(prefix && String(data.proCode) === prefix + "0000" &&
      /^\d{6}$/.test(cityCode) && cityCode.startsWith(prefix) && cityCode !== String(data.proCode));
  }
  if (!Number.isFinite(row.lat) || !Number.isFinite(row.lon) || Math.abs(row.lat) > 90 ||
      Math.abs(row.lon) > 180 || row.country === "CN" && (row.lat < 17 || row.lat > 54 || row.lon < 73 || row.lon > 136)) {
    row.lat = row.lon = undefined;
  }
  return row;
}

function vote(rows, field, previous) {
  const scores = new Map();
  for (const row of rows) {
    const key = row[field];
    if (!key) continue;
    const item = scores.get(key) ?? { key, count: 0, weight: 0, coded: 0, detail: 0 };
    item.count++;
    item.weight += row.weight;
    if (field === "city" && row.codedCity) item.coded++;
    if (field === "city" || field === "region") {
      item.detail += Number(Boolean(row.asn)) + Number(Number.isFinite(row.lat) && Number.isFinite(row.lon));
    }
    scores.set(key, item);
  }
  const [first, second] = [...scores.values()].sort((a, b) =>
    b.count - a.count || b.weight - a.weight || b.coded - a.coded ||
    Number(b.key === previous) - Number(a.key === previous) || b.detail - a.detail);
  return { value: first?.key, count: first?.count ?? 0,
    verified: Boolean(first && first.count >= 2 && first.count > (second?.count ?? 0)) };
}

function combine(rows, previous) {
  if (!rows.length) return undefined;
  const country = vote(rows, "country", previous?.country);
  const national = rows.filter(row => row.country === country.value);
  const prior = previous?.country === country.value ? previous : undefined;
  const region = vote(national, "region", prior?.region);
  const regional = national.filter(row => !region.value || row.region === region.value);
  const city = vote(regional, "city", prior?.region === region.value ? prior?.city : undefined);
  const point = regional.find(row => (!city.value || row.city === city.value) &&
    Number.isFinite(row.lat) && Number.isFinite(row.lon));
  return {
    country: country.value, region: region.value ?? "", city: city.value ?? "",
    regionCode: country.value === "CN" ? provinces.get(region.value)?.code : undefined,
    countryVerified: country.verified, provinceVerified: country.verified && region.verified,
    cityVerified: country.verified && region.verified && city.verified,
    votes: rows.length, provinceVotes: region.count, cityVotes: city.count,
    isp: vote(national, "isp").value ?? "", asn: vote(national, "asn").value,
    lat: point?.lat, lon: point?.lon
  };
}

function requestLocation(provider, ip, signal) {
  return new Promise((resolve, reject) => {
    const req = https.get(provider.url + encodeURIComponent(ip), {
      family: 4, signal, maxHeaderSize: 16384,
      headers: { "User-Agent": "OsmiumServer/1.0", Accept: "application/json", "Accept-Encoding": "identity" }
    }, response => {
      if (response.statusCode !== 200 || Number(response.headers["content-length"]) > 8192) {
        response.destroy();
        const delay = Number(response.headers["retry-after"]);
        reject(Object.assign(new Error("geo response rejected"), {
          status: response.statusCode, retryMs: Number.isFinite(delay) && delay > 0 ? delay * 1000 : 60_000
        }));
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

const parallelAddresses = 48;
const backgroundAddresses = 24;
const maxQueued = 1024;
const resultTtl = 3600_000;

export class RelayGeoIndex {
  cache = new Map();
  pending = new Map();
  queue = new Set();
  activeQueue = new Set();
  blockedUntil = new Map();
  stopped = false;
  controller = new AbortController();

  constructor(isPublic, clock = Date.now, request) {
    this.isPublic = isPublic;
    this.clock = clock;
    this.lookupProvider = request;
    this.configure({});
  }

  configure(weights) {
    const next = providers.map(source => ({ ...source, weight: weights[source.name] ?? source.weight }))
      .filter(source => source.weight > 0);
    if (JSON.stringify(next) === JSON.stringify(this.sources)) {
      for (const entry of this.cache.values()) {
        if (!entry.value) continue;
        entry.value = { ...entry.value, region: placeName(entry.value.region), city: placeName(entry.value.city) };
      }
      return;
    }
    this.sources = next;
    this.epoch = (this.epoch ?? 0) + 1;
    this.cache.clear();
  }

  get(address) {
    const ip = canonicalIp(address);
    const entry = this.cache.get(ip);
    if (!entry) return undefined;
    if (entry.expires <= this.clock()) {
      this.cache.delete(ip);
      return undefined;
    }
    return entry.value;
  }

  prune() {
    const now = this.clock();
    for (const [ip, entry] of this.cache) {
      if (entry.expires <= now) this.cache.delete(ip);
    }
  }

  warm(address, active = false) {
    const ip = canonicalIp(address);
    if (this.stopped || !ip || !this.sources.length ||
        !(this.isPublic(ip) || /^[23][0-9a-f]{3}:/.test(ip))) return;
    const job = this.pending.get(ip);
    if (job) {
      if (active && this.queue.delete(ip)) {
        this.activeQueue.add(ip);
        this.drain();
      }
      return job;
    }
    const now = this.clock();
    const entry = this.cache.get(ip);
    if (entry && now < entry.retryAt) return;
    if (this.activeQueue.size + this.queue.size >= (active ? maxQueued : maxQueued / 2)) return;
    const work = { ready: Promise.withResolvers() };
    this.pending.set(ip, work);
    (active ? this.activeQueue : this.queue).add(ip);
    this.drain();
    return work;
  }

  async lookup(address, timeoutMs, active = true) {
    const ip = canonicalIp(address);
    const job = this.warm(ip, active);
    const current = this.get(ip);
    if (!job || current?.provinceVerified || timeoutMs <= 0) return current;
    let timer;
    try {
      await Promise.race([job.ready.promise, new Promise(resolve => {
        timer = setTimeout(resolve, timeoutMs);
      })]);
      return this.get(ip);
    } finally {
      clearTimeout(timer);
    }
  }

  drain() {
    while (!this.stopped && (this.activeQueue.size || this.queue.size)) {
      const active = this.activeQueue.size > 0;
      const running = this.pending.size - this.activeQueue.size - this.queue.size;
      if (running >= (active ? parallelAddresses : backgroundAddresses)) return;
      if (!active && this.backgroundTimer) return;
      const queue = active ? this.activeQueue : this.queue;
      const ip = queue.values().next().value;
      queue.delete(ip);
      const job = this.pending.get(ip);
      if (!active) {
        this.backgroundTimer = setTimeout(() => {
          this.backgroundTimer = undefined;
          this.drain();
        }, 350).unref();
      }
      void this.resolveLocation(ip, job).catch(() => {
        if (!this.stopped) console.warn("[community-relay] Online location lookup failed");
      }).finally(() => {
        job.ready.resolve();
        this.pending.delete(ip);
        this.drain();
      });
    }
  }

  async resolveLocation(ip, job) {
    const start = this.clock();
    const epoch = this.epoch;
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(2500)]);
    const sources = this.sources.filter(source => (this.blockedUntil.get(source.name) ?? 0) <= start);
    const responses = [];
    const previous = this.get(ip);
    const publish = final => {
      if (this.stopped || epoch !== this.epoch) return;
      const value = combine(responses.filter(Boolean), previous);
      const now = this.clock();
      const stable = value?.countryVerified && (value.country !== "CN" || value.provinceVerified);
      if (previous && (!value || !stable && previous.provinceVerified)) {
        if (final) {
          const entry = this.cache.get(ip);
          if (entry) entry.retryAt = Math.min(entry.expires, now + 60_000);
        }
        return;
      }
      const ttl = value ? resultTtl : 5_000;
      const refresh = !value ? ttl : stable ? ttl - 300_000 : 60_000;
      this.cache.delete(ip);
      this.cache.set(ip, { value, expires: start + ttl, retryAt: start + refresh });
      if (this.cache.size > 8192) this.cache.delete(this.cache.keys().next().value);
      if (stable || final) job.ready.resolve();
    };
    await Promise.all(sources.map(async (source, index) => {
      try {
        const row = parseLocation(source, ip, await (this.lookupProvider ?? requestLocation)(source, ip, signal));
        if (!row) throw new Error("Invalid location response");
        if (this.stopped || epoch !== this.epoch) return;
        responses[index] = row;
      } catch (error) {
        if (this.stopped || epoch !== this.epoch) return;
        if (error?.status === 429) this.blockedUntil.set(source.name, this.clock() + (error.retryMs ?? 60_000));
        return;
      }
      publish(false);
    }));
    publish(true);
  }

  close() {
    this.stopped = true;
    clearTimeout(this.backgroundTimer);
    this.controller.abort();
    for (const job of this.pending.values()) job.ready.resolve();
    this.pending.clear();
    this.activeQueue.clear();
    this.queue.clear();
    this.cache.clear();
  }
}
