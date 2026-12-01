/** Small non-interactive OSM map around one point (server-rendered). Tile requests reveal only the area, not who is there. */
const TILE = 256;
const px = (lat: number, lng: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return { x: ((lng + 180) / 360) * TILE * 2 ** z, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * TILE * 2 ** z };
};

export function StaticMap({ lat, lng, z = 16, label, dashed }: { lat: number; lng: number; z?: number; label: string; dashed?: boolean }) {
  const p = px(lat, lng, z);
  const tx = Math.floor(p.x / TILE);
  const ty = Math.floor(p.y / TILE);
  const tiles: { x: number; y: number; dx: number; dy: number }[] = [];
  for (let i = -2; i <= 2; i++) for (let j = -1; j <= 1; j++) tiles.push({ x: tx + i, y: ty + j, dx: Math.round((tx + i) * TILE - p.x), dy: Math.round((ty + j) * TILE - p.y) });
  return (
    <div className="fld-map" role="img" aria-label={label}>
      {tiles.map((t) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={`${t.x}-${t.y}`} loading="lazy" src={`https://tile.openstreetmap.org/${z}/${t.x}/${t.y}.png`} alt="" style={{ left: `calc(50% + ${t.dx}px)`, top: `calc(50% + ${t.dy}px)` }} />
      ))}
      <span className={`fld-pin ${dashed ? "dashed" : ""}`} aria-hidden="true" />
      <small className="fld-map-attr">© OpenStreetMap</small>
    </div>
  );
}
