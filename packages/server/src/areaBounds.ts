// The geographic bounds and the shape of an area preset (areas/<name>.json), for the press catalogue: which towns lie
// in a regional map and how tall a map block of the area is. Spherical formulas of the projections the presets use
// (transverse Mercator with the GRS80 meridian arc: EPSG:3067, KKJ and +proj=tmerc; north polar stereographic;
// geographic): good to a few kilometres, which is enough to pick towns, not to draw.

const R = 6371000;
const rad = Math.PI / 180;

interface Proj { forward(lon: number, lat: number): [number, number]; inverse(x: number, y: number): [number, number] }

function param(s: string, key: string, dflt: number): number {
  const m = new RegExp(`\\+${key}=(-?[\\d.]+)`).exec(s);
  return m ? Number(m[1]) : dflt;
}

// GRS80: the meridian arc from the equator (northing of transverse Mercator), and its inverse
const A = 6378137, E2 = 0.00669438;
const M1 = 1 - E2 / 4 - (3 * E2 * E2) / 64, M2 = (3 * E2) / 8 + (3 * E2 * E2) / 32, M3 = (15 * E2 * E2) / 256;
const arc = (phi: number) => A * (M1 * phi - M2 * Math.sin(2 * phi) + M3 * Math.sin(4 * phi));
function arcInverse(m: number): number {
  let phi = m / (A * M1);
  for (let i = 0; i < 8; i++) phi += (m - arc(phi)) / (A * M1);
  return phi;
}

function tmerc(lon0: number, k: number, x0: number, y0: number): Proj {
  return {
    forward(lon, lat) {
      const l = lat * rad, d = (lon - lon0) * rad;
      const b = Math.cos(l) * Math.sin(d);
      return [x0 + k * A * Math.atanh(b), y0 + k * arc(Math.atan2(Math.tan(l), Math.cos(d)))];
    },
    inverse(x, y) {
      const xp = (x - x0) / (k * A), d = arcInverse((y - y0) / k);
      return [lon0 + Math.atan2(Math.sinh(xp), Math.cos(d)) / rad, Math.asin(Math.sin(d) / Math.cosh(xp)) / rad];
    },
  };
}

function northStere(lon0: number, latTs: number, radius: number): Proj {
  const f = radius * (1 + Math.sin(latTs * rad));
  return {
    forward(lon, lat) {
      const rho = f * Math.tan(Math.PI / 4 - (lat * rad) / 2), d = (lon - lon0) * rad;
      return [rho * Math.sin(d), -rho * Math.cos(d)];
    },
    inverse(x, y) {
      const rho = Math.hypot(x, y);
      return [lon0 + Math.atan2(x, -y) / rad, 90 - (2 * Math.atan(rho / f)) / rad];
    },
  };
}

const geographic: Proj = { forward: (lon, lat) => [lon, lat], inverse: (x, y) => [x, y] };

/** The projection of a CRS string, or undefined when it is not one of the kinds above. */
export function projectionOf(crs: string): Proj | undefined {
  const c = crs.trim();
  if (/^(EPSG:4326|WGS84|CRS:84|EPSG:4258)$/i.test(c) || /\+proj=(longlat|latlong)/.test(c)) return geographic;
  if (/^EPSG:3067$/i.test(c)) return tmerc(27, 0.9996, 500000, 0);
  if (/^EPSG:2393$/i.test(c)) return tmerc(27, 1, 3500000, 0);
  if (/\+proj=(tmerc|utm)/.test(c)) {
    if (/\+proj=utm/.test(c)) { const zone = param(c, "zone", 35); return tmerc(zone * 6 - 183, 0.9996, 500000, 0); }
    return tmerc(param(c, "lon_0", 0), param(c, "k", param(c, "k_0", 1)), param(c, "x_0", 0), param(c, "y_0", 0));
  }
  if (/\+proj=stere/.test(c) && param(c, "lat_0", 0) === 90) return northStere(param(c, "lon_0", 0), param(c, "lat_ts", 90), param(c, "R", R));
  return undefined;
}

/** Points along the edges of a box, corners included. */
function edgePoints(x1: number, y1: number, x2: number, y2: number, n = 8): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([x1 + (x2 - x1) * t, y1], [x1 + (x2 - x1) * t, y2], [x1, y1 + (y2 - y1) * t], [x2, y1 + (y2 - y1) * t]);
  }
  return pts;
}

export interface AreaShape {
  /** west, south, east, north in degrees */
  bounds: [number, number, number, number];
  /** height / width of the area in the map projection: a block of width w is w × aspect tall */
  aspect: number;
}

/** The bounds and aspect of an area preset's projection object, or undefined when its CRS is not understood. */
export function areaShape(projection: Record<string, unknown>): AreaShape | undefined {
  const crs = typeof projection.crs === "string" ? projection.crs : undefined;
  const bboxcrs = typeof projection.bboxcrs === "string" ? projection.bboxcrs : crs;
  const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((k) => projection[k]);
  if (!crs || !bboxcrs || ![x1, y1, x2, y2].every((v) => typeof v === "number" && Number.isFinite(v))) return undefined;
  const map = projectionOf(crs), box = projectionOf(bboxcrs);
  if (!map || !box) return undefined;
  const lonlat = edgePoints(x1 as number, y1 as number, x2 as number, y2 as number).map(([x, y]) => box.inverse(x, y));
  const lons = lonlat.map((p) => p[0]), lats = lonlat.map((p) => p[1]);
  const xy = lonlat.map(([lon, lat]) => map.forward(lon, lat));
  const w = Math.max(...xy.map((p) => p[0])) - Math.min(...xy.map((p) => p[0]));
  const h = Math.max(...xy.map((p) => p[1])) - Math.min(...xy.map((p) => p[1]));
  if (!(w > 0) || !(h > 0)) return undefined;
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return { bounds: [r(Math.min(...lons)), r(Math.min(...lats)), r(Math.max(...lons)), r(Math.max(...lats))], aspect: r(h / w) };
}
