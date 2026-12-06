"use client";
import "leaflet/dist/leaflet.css";
import type { GeoJSON as GeoJSONLayer, Layer, Map as LeafletMap, Path, PathOptions } from "leaflet";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import { FC, useEffect, useMemo, useRef, useState } from "react";
import { PopulationProcessor } from "./PopulationProcessor";
import { Population } from "./Population.type";

type Mode = "population" | "change";
type AreaProperties = { name: string };
type AreaValue = { from: number | null; to: number | null };

const POPULATION_SCALE = {
  bins: [30, 100, 300, 1000],
  colors: ["#cce3fd", "#84b9f3", "#338ced", "#1b64be", "#0e3d7e"],
  labels: ["30人未満", "30〜99人", "100〜299人", "300〜999人", "1,000人以上"],
};
const CHANGE_SCALE = {
  bins: [-30, -15, -5, 5, 15],
  colors: ["#a32d2d", "#e24b4a", "#f09595", "#e4e4e4", "#84b9f3", "#257de0"],
  labels: ["−30%以下", "−30〜−15%", "−15〜−5%", "±5%未満", "+5〜+15%", "+15%以上"],
};

const GSI_ATTRIBUTION = '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>';
const DATA_ATTRIBUTION = "境界 e-Stat 令和2年国勢調査 小地域 | 人口 有田川町";

const binIndex = (value: number, bins: number[]) => {
  let i = 0;
  while (i < bins.length && value >= bins[i]) i++;
  return i;
};

const formatNum = (n: number) => n.toLocaleString("ja-JP");
const formatSigned = (n: number, digits = 0) =>
  `${n > 0 ? "+" : ""}${digits ? n.toFixed(digits) : formatNum(n)}`;

const changeRate = (value: AreaValue) =>
  value.from && value.to !== null ? ((value.to - value.from) / value.from) * 100 : null;

export const PopulationMap: FC<{
  populations: Population[];
  selectDate: { from: string; to: string } | null;
}> = ({ populations, selectDate }) => {
  const dateOfSurvey = useMemo(
    () => new PopulationProcessor(populations).getDateOfSurvey(),
    [populations]
  );
  const fromDate = selectDate?.from ?? dateOfSurvey[0];
  const toDate = selectDate?.to ?? dateOfSurvey[dateOfSurvey.length - 1];
  const [mode, setMode] = useState<Mode>("change");

  const values = useMemo(() => {
    const byName = new Map<string, AreaValue>();
    for (const pop of populations) {
      if (pop["調査年月日"] !== fromDate && pop["調査年月日"] !== toDate) continue;
      const current = byName.get(pop["地域名"]) ?? { from: null, to: null };
      if (pop["調査年月日"] === fromDate) current.from = Number(pop["総人口"]);
      if (pop["調査年月日"] === toDate) current.to = Number(pop["総人口"]);
      byName.set(pop["地域名"], current);
    }
    return byName;
  }, [populations, fromDate, toDate]);

  const containerRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<GeoJSONLayer | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  // 地図だけ画面幅いっぱいに広げる。100vw は縦スクロールバーの幅を含むので、実際に見えている幅を使う
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const stateRef = useRef({ values, mode, fromDate, toDate });
  stateRef.current = { values, mode, fromDate, toDate };
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let map: LeafletMap | null = null;
    let cancelled = false;

    (async () => {
      const [L, geo] = await Promise.all([import("leaflet"), import("./aridagawa-oaza.geo.json")]);
      if (cancelled || !containerRef.current) return;

      map = L.map(containerRef.current, { zoomSnap: 0.25 });
      mapRef.current = map;
      const baseLayers = {
        OpenStreetMap: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: `&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors | ${DATA_ATTRIBUTION}`,
        }),
        "標準地図（地理院）": L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png", {
          maxZoom: 18,
          attribution: `${GSI_ATTRIBUTION} | ${DATA_ATTRIBUTION}`,
        }),
        "淡色地図（地理院）": L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
          maxZoom: 18,
          attribution: `${GSI_ATTRIBUTION} | ${DATA_ATTRIBUTION}`,
        }),
        "航空写真（地理院）": L.tileLayer(
          "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg",
          { maxZoom: 18, attribution: `${GSI_ATTRIBUTION} | ${DATA_ATTRIBUTION}` }
        ),
      };
      baseLayers.OpenStreetMap.addTo(map);
      L.control.layers(baseLayers, undefined, { position: "topright" }).addTo(map);

      const layer = L.geoJSON(geo.default as FeatureCollection<Geometry, AreaProperties>, {
        onEachFeature: (feature: Feature<Geometry, AreaProperties>, featureLayer: Layer) => {
          featureLayer.bindTooltip(() => tooltipHtml(feature.properties.name), { sticky: true });
          featureLayer.on("mouseover", () =>
            (featureLayer as Path).setStyle({ weight: 3, color: "#1c1a17" })
          );
          featureLayer.on("mouseout", () => layer.resetStyle(featureLayer));
        },
      }).addTo(map);
      map.fitBounds(layer.getBounds(), { padding: [12, 12] });
      layerRef.current = layer;
      setReady(true);
    })();

    const tooltipHtml = (name: string) => {
      const { values, fromDate, toDate } = stateRef.current;
      const value = values.get(name);
      if (!value || value.to === null) return `<b>${name}</b><br>データなし`;
      let html = `<b>${name}</b><br>${toDate}　${formatNum(value.to)}人`;
      if (value.from !== null && fromDate !== toDate) {
        const diff = value.to - value.from;
        const rate = changeRate(value);
        html += `<br>${fromDate}　${formatNum(value.from)}人`;
        html += `<br>増減 ${formatSigned(diff)}人${rate === null ? "" : `（${formatSigned(rate, 1)}%）`}`;
      }
      return html;
    };

    return () => {
      cancelled = true;
      layerRef.current = null;
      mapRef.current = null;
      map?.remove();
    };
  }, []);

  useEffect(() => {
    const layer = layerRef.current;
    if (!ready || !layer) return;
    const scale = mode === "population" ? POPULATION_SCALE : CHANGE_SCALE;
    layer.options.style = (feature) => {
      const value = values.get((feature?.properties as AreaProperties).name);
      const v =
        !value || value.to === null ? null : mode === "population" ? value.to : changeRate(value);
      const style: PathOptions =
        v === null
          ? { color: "#8a8275", weight: 1, dashArray: "3", fillOpacity: 0 }
          : { color: "#ffffff", weight: 1, fillOpacity: 0.55, fillColor: scale.colors[binIndex(v, scale.bins)] };
      return style;
    };
    layer.setStyle(layer.options.style);
  }, [ready, mode, values]);

  useEffect(() => {
    const update = () => setViewportWidth(document.documentElement.clientWidth);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  // 全画面表示。Fullscreen API が使えないブラウザ（iPhone の Safari など）では、画面に固定した重ね表示で代わりにする
  const fullscreenRef = useRef<HTMLDivElement>(null);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isOverlay, setIsOverlay] = useState(false);
  const isExpanded = isNativeFullscreen || isOverlay;

  useEffect(() => {
    const onChange = () =>
      setIsNativeFullscreen(document.fullscreenElement === fullscreenRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  useEffect(() => {
    if (!isOverlay) return;
    const onKeyDown = (e: KeyboardEvent) => e.key === "Escape" && setIsOverlay(false);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOverlay]);

  const toggleFullscreen = () => {
    const el = fullscreenRef.current;
    if (!el) return;
    if (isOverlay) return setIsOverlay(false);
    if (document.fullscreenElement) return void document.exitFullscreen();
    if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => setIsOverlay(true));
    } else {
      setIsOverlay(true);
    }
  };

  useEffect(() => {
    mapRef.current?.invalidateSize();
  }, [viewportWidth, ready, isExpanded]);

  const scale = mode === "population" ? POPULATION_SCALE : CHANGE_SCALE;
  const buttonClass = (active: boolean) =>
    `px-3 py-1 text-xs md:text-sm border transition-colors ${
      active ? "bg-ink text-paper border-ink" : "border-rule text-ink-soft hover:border-ink"
    }`;

  return (
    <div
      ref={fullscreenRef}
      className={isExpanded ? "flex flex-col bg-paper p-3 md:p-4" : undefined}
      style={isOverlay ? { position: "fixed", inset: 0, zIndex: 1000 } : undefined}
    >
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button type="button" className={buttonClass(mode === "population")} onClick={() => setMode("population")}>
          人口（{toDate}）
        </button>
        <button type="button" className={buttonClass(mode === "change")} onClick={() => setMode("change")}>
          増減率（{fromDate} → {toDate}）
        </button>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 mb-3 text-xs text-ink-soft">
        {scale.colors.map((color, i) => (
          <span key={color} className="flex items-center gap-1.5">
            <i className="inline-block w-3 h-3 rounded-sm" style={{ background: color }} />
            {scale.labels[i]}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <i className="inline-block w-3 h-3 rounded-sm border border-dashed border-ink-faint" />
          データなし
        </span>
      </div>
      <div
        className={`relative ${isExpanded ? "flex-1 min-h-0" : "h-[480px] md:h-[640px]"}`}
        style={
          isExpanded || viewportWidth === null
            ? undefined
            : { width: viewportWidth, marginLeft: `calc(50% - ${viewportWidth / 2}px)` }
        }
      >
        {/* Leaflet がこの要素に自分のクラスを足すので、className は変えない */}
        <div ref={containerRef} className="h-full w-full border-y-2 border-ink isolate" />
        <button
          type="button"
          onClick={toggleFullscreen}
          aria-label={isExpanded ? "全画面表示を終了" : "地図を全画面で表示"}
          title={isExpanded ? "全画面表示を終了" : "全画面で表示"}
          className="absolute left-[10px] top-[84px] z-10 flex h-[34px] w-[34px] items-center justify-center rounded border-2 border-black/20 bg-white bg-clip-padding text-ink hover:bg-[#f4f4f4]"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            {isExpanded ? (
              <path d="M6 1v5H1M10 1v5h5M6 15v-5H1M10 15v-5h5" />
            ) : (
              <path d="M1 6V1h5M15 6V1h-5M1 10v5h5M15 10v5h-5" />
            )}
          </svg>
        </button>
      </div>
      {!isExpanded && (
        <p className="mt-2 text-xs text-ink-faint">
          地区にカーソルを合わせると人数が表示されます。「大薗」は境界データに区画がないため地図には表示されません。
        </p>
      )}
    </div>
  );
};
