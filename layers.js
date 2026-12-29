/* =====================================================================
   LAYERS: map provider (OpenStreetMap / Mapbox) and satellite view
   Loaded BEFORE app.js. Uses globals from app.js at run time:
   map, showNotification, ensureRouteLayer
   ===================================================================== */

/* ---------------- SETTINGS (saved on the device) ---------------- */
const SETTINGS_KEY = "nav_settings";

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
  } catch (e) {
    return {};
  }
}

const settings = Object.assign(
  { provider: "osm", satellite: false, mapboxToken: "" },
  loadSettings()
);
if (settings.provider === "mapbox" && !settings.mapboxToken) settings.provider = "osm";

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (e) {}
}

/* ---------------- BASE MAP STYLES ---------------- */
function rasterStyle(id, tiles, tileSize, maxzoom, attribution) {
  return {
    version: 8,
    sources: { [id]: { type: "raster", tiles, tileSize, maxzoom, attribution } },
    layers: [{ id, type: "raster", source: id }]
  };
}

function buildStyle() {
  // Mapbox: their Raster Tiles API works with any map engine (needs a public token)
  if (settings.provider === "mapbox" && settings.mapboxToken) {
    const styleId = settings.satellite ? "satellite-streets-v12" : "streets-v12";
    const token = encodeURIComponent(settings.mapboxToken);
    return rasterStyle(
      "mapbox",
      [`https://api.mapbox.com/styles/v1/mapbox/${styleId}/tiles/256/{z}/{x}/{y}@2x?access_token=${token}`],
      256, settings.satellite ? 19 : 22, "© Mapbox © OpenStreetMap contributors"
    );
  }

  // OpenStreetMap satellite = Esri World Imagery (OSM itself has no imagery).
  // maxzoom 17: Esri has no pictures beyond that in many places, so the map
  // stretches level 17 instead of asking for tiles that come back empty.
  if (settings.satellite) {
    return rasterStyle(
      "esri",
      ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      256, 17, "Imagery © Esri, Maxar, Earthstar Geographics"
    );
  }

  return "https://tiles.openfreemap.org/styles/liberty"; // OpenStreetMap data, vector
}

function applyBaseMap() {
  saveSettings();
  map.setStyle(buildStyle()); // wipes custom layers -> restoreLayers() runs on "style.load"
  map.setMaxZoom(settings.satellite ? 20 : 22);
  syncPanel();
}

/* ---------------- INIT (called from initMap) ---------------- */
function initLayers() {
  map.on("style.load", restoreLayers);
  map.on("error", onMapError);

  setupLayersPanel();
}

// Every style swap deletes our sources/layers, so put them back
function restoreLayers() {
  ensureRouteLayer();
}

function onMapError(e) {
  const status = e && e.error && e.error.status;
  if (settings.provider === "mapbox" && (status === 401 || status === 403)) {
    showNotification("Mapbox token rejected - back to OpenStreetMap");
    settings.provider = "osm";
    settings.mapboxToken = "";
    wantMapbox = true; // keep the token box open so it can be fixed
    applyBaseMap();
  }
}

/* ---------------- LAYERS PANEL ---------------- */
let wantMapbox = false; // user picked Mapbox but hasn't entered a token yet

function setupLayersPanel() {
  const panel = document.getElementById("layersPanel");

  document.getElementById("layersBtn").addEventListener("click", () => {
    panel.hidden = !panel.hidden;
  });

  document.addEventListener("pointerdown", e => {
    if (!panel.hidden && !e.target.closest("#layersPanel, #layersBtn")) panel.hidden = true;
  });

  document.querySelectorAll("#providerSeg button").forEach(b =>
    b.addEventListener("click", () => setProvider(b.dataset.v))
  );
  document.querySelectorAll("#typeSeg button").forEach(b =>
    b.addEventListener("click", () => setSatellite(b.dataset.v === "satellite"))
  );

  document.getElementById("saveTokenBtn").addEventListener("click", saveToken);

  syncPanel();
}

function syncPanel() {
  const showMapbox = wantMapbox || settings.provider === "mapbox";

  document.querySelectorAll("#providerSeg button").forEach(b =>
    b.classList.toggle("on", (b.dataset.v === "mapbox") === showMapbox)
  );
  document.querySelectorAll("#typeSeg button").forEach(b =>
    b.classList.toggle("on", (b.dataset.v === "satellite") === settings.satellite)
  );

  document.getElementById("tokenRow").hidden = !showMapbox;
  document.getElementById("mapboxToken").value = settings.mapboxToken;
}

function setProvider(v) {
  if (v === "mapbox") {
    wantMapbox = true;
    if (settings.mapboxToken) {
      settings.provider = "mapbox";
      applyBaseMap();
    } else {
      syncPanel(); // shows the token box
    }
  } else {
    wantMapbox = false;
    settings.provider = "osm";
    applyBaseMap();
  }
}

function setSatellite(on) {
  settings.satellite = on;
  applyBaseMap();
}

function saveToken() {
  const token = document.getElementById("mapboxToken").value.trim();

  if (token.startsWith("sk.")) {
    return showNotification("That is a secret token - use a public one (pk...)");
  }
  if (!/^pk\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    return showNotification("Not a valid Mapbox public token");
  }

  settings.mapboxToken = token;
  settings.provider = "mapbox";
  wantMapbox = true;
  applyBaseMap();
}
