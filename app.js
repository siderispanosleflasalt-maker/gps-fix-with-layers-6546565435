let map;
let userPos = [23.7275, 37.9838]; // fallback until the first real GPS fix
let hasGpsFix = false;
let destination = null;
let destinationName = "";

let routeSteps = [];
let stepIndex = 0;
let routeCoords = [];
let routeDistance = 0;   // metres, from OSRM
let routeDuration = 0;   // seconds, from OSRM

let userMarker;
let followUser = true;
let driveMode = false; // drive mode: camera locks on the user AND rotates with their direction
let is3D = true;

let currentHeading = 0;
let lastGpsPos = null;   // previous point used for the direction line
const MIN_MOVE = 5;      // metres the user must move before we trust a new direction (filters GPS jitter)
let currentSpeed = 0; // m/s

/* ---------------- ICONS ---------------- */
const ICONS = {
  pin: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
  clock: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  flag: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></svg>'
};

function setNavInfo(iconName, text) {
  const el = document.getElementById("steps");
  el.innerHTML = ICONS[iconName];          // static markup only
  const span = document.createElement("span");
  span.textContent = text;                 // user/search text goes in as plain text
  el.appendChild(span);
}

/* ---------------- MAP ---------------- */
function initMap() {
  map = new maplibregl.Map({
    container: "map",
    style: buildStyle(),
    center: userPos,
    zoom: 16,
    pitch: 60,
    bearing: 0,
    maxZoom: settings.satellite ? 20 : 22
  });

  map.on("load", applyView);

  // If the user pans the map by hand, stop snapping back to the car
  map.on("dragstart", e => {
    if (e.originalEvent && !driveMode) followUser = false;
  });

  // Marker lies flat on the map and rotates with the map bearing correctly
  userMarker = new maplibregl.Marker({
    element: createArrow(),
    rotationAlignment: "map",
    pitchAlignment: "map"
  })
    .setLngLat(userPos)
    .addTo(map);

  initLayers();
  trackGPS();
  setupSearch();
}

/* ---------------- NOTIFICATION ---------------- */
function showNotification(text) {
  const el = document.createElement("div");

  el.textContent = text;
  el.style.position = "absolute";
  el.style.top = "80px";
  el.style.left = "50%";
  el.style.transform = "translateX(-50%)";
  el.style.background = "rgba(0,0,0,0.85)";
  el.style.color = "white";
  el.style.padding = "10px 16px";
  el.style.borderRadius = "12px";
  el.style.zIndex = "9999";
  el.style.fontSize = "14px";

  document.body.appendChild(el);

  setTimeout(() => el.remove(), 2000);
}

/* ---------------- ARROW ---------------- */
function createArrow() {
  const wrapper = document.createElement("div");
  wrapper.className = "arrow-wrapper";

  const arrow = document.createElement("div");
  arrow.className = "arrow";

  wrapper.appendChild(arrow);
  return wrapper;
}

/* ---------------- GPS ---------------- */
function trackGPS() {
  if (!navigator.geolocation) {
    showNotification("GPS not supported on this device");
    return;
  }

  navigator.geolocation.watchPosition(
    pos => {
      userPos = [pos.coords.longitude, pos.coords.latitude];
      userMarker.setLngLat(userPos);

      /* SPEED */
      const speed = Math.max(pos.coords.speed || 0, 0);
      currentSpeed = speed;
      document.getElementById("speedValue").textContent = Math.round(speed * 3.6);

      /* DIRECTION: draw an invisible line from the previous point to the new one
         and use its angle (bearing, 0-360 deg, 0 = north) as the heading */
      if (!lastGpsPos) {
        lastGpsPos = [...userPos];
      } else if (getDistance(lastGpsPos, userPos) >= MIN_MOVE) {
        currentHeading = getBearing(lastGpsPos, userPos);
        lastGpsPos = [...userPos];
      }

      // The red arrow always turns to the direction of travel
      userMarker.setRotation(currentHeading);

      /* CAMERA */
      if (!hasGpsFix) {
        hasGpsFix = true;
        map.jumpTo({ center: userPos });
      } else if (followUser || driveMode) {
        updateCamera();
      }

      updateLiveNav();
    },
    err => {
      console.log(err);
      showNotification(
        err.code === 1 ? "Location permission denied" : "Can't get GPS position"
      );
    },
    {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 15000
    }
  );
}

function updateCamera() {
  map.easeTo({
    center: userPos,
    duration: 200,
    pitch: is3D ? 60 : 0,
    bearing: driveMode ? currentHeading : map.getBearing()
  });
}

/* ---------------- SEARCH (autocomplete suggestions) ---------------- */
const RECENT_KEY = "nav_recent_searches";
let suggestTimer = null;
let suggestAbort = null;
let lastSuggestions = [];

function setupSearch() {
  const box = document.getElementById("searchBox");

  // type -> wait 300 ms after the last key -> fetch suggestions
  box.addEventListener("input", () => {
    clearTimeout(suggestTimer);
    const q = box.value.trim();

    if (q.length < 2) {
      if (suggestAbort) suggestAbort.abort();
      lastSuggestions = [];
      q ? hideSuggestions() : showRecents();
      return;
    }
    suggestTimer = setTimeout(() => fetchSuggestions(q), 300);
  });

  box.addEventListener("focus", () => {
    if (!box.value.trim()) showRecents();
    else if (lastSuggestions.length) renderSuggestions(lastSuggestions);
  });

  box.addEventListener("keydown", e => {
    if (e.key === "Enter") searchDestination();
    if (e.key === "Escape") hideSuggestions();
  });

  // tap anywhere else (or drag the map) -> close the list
  document.addEventListener("pointerdown", e => {
    if (!e.target.closest("#searchBar, #suggestions")) hideSuggestions();
  });
}

/* Photon (OpenStreetMap) supports search-as-you-type; results near the user rank higher */
async function queryPlaces(q, signal) {
  let url = `https://photon.komoot.io/api/?limit=6&q=${encodeURIComponent(q)}`;
  if (hasGpsFix) url += `&lat=${userPos[1]}&lon=${userPos[0]}`;

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error("Search failed");

  const data = await res.json();
  return data.features.map(featureToPlace);
}

function featureToPlace(f) {
  const p = f.properties;
  const [lon, lat] = f.geometry.coordinates;
  const street = [p.street, p.housenumber].filter(Boolean).join(" ");

  const name = p.name || street || p.city || p.country || "Unknown place";
  const parts = [p.name ? street : "", p.city || p.county, p.state, p.country]
    .filter(Boolean)
    .filter(x => x !== name);

  return { name, sub: [...new Set(parts)].join(", "), lon, lat };
}

async function fetchSuggestions(q) {
  if (suggestAbort) suggestAbort.abort(); // drop the previous, now outdated request
  suggestAbort = new AbortController();

  try {
    lastSuggestions = await queryPlaces(q, suggestAbort.signal);
    renderSuggestions(lastSuggestions);
  } catch (e) {
    if (e.name === "AbortError") return;
    console.error(e);
    renderMessage("Can't load suggestions");
  }
}

/* ---- dropdown rendering (all text via textContent, so nothing can inject HTML) ---- */
function hideSuggestions() {
  document.getElementById("suggestions").hidden = true;
}

function renderMessage(text) {
  const list = document.getElementById("suggestions");
  list.replaceChildren();
  const div = document.createElement("div");
  div.className = "sugg-msg";
  div.textContent = text;
  list.appendChild(div);
  list.hidden = false;
}

function makeItem(place, iconName) {
  const item = document.createElement("div");
  item.className = "sugg-item";
  item.insertAdjacentHTML("beforeend", ICONS[iconName]);

  const text = document.createElement("div");
  text.className = "sugg-text";

  const title = document.createElement("div");
  title.className = "sugg-title";
  title.textContent = place.name;
  text.appendChild(title);

  if (place.sub) {
    const sub = document.createElement("div");
    sub.className = "sugg-sub";
    sub.textContent = place.sub;
    text.appendChild(sub);
  }
  item.appendChild(text);

  if (hasGpsFix) {
    const d = getDistance(userPos, [place.lon, place.lat]);
    const dist = document.createElement("div");
    dist.className = "sugg-dist";
    dist.textContent = d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(d < 10000 ? 1 : 0)} km`;
    item.appendChild(dist);
  }

  // pointerdown (not click) so it fires before the input loses focus
  item.addEventListener("pointerdown", e => {
    e.preventDefault();
    selectPlace(place);
  });
  return item;
}

function renderSuggestions(places) {
  if (!places.length) return renderMessage("No results");

  const list = document.getElementById("suggestions");
  list.replaceChildren(...places.map(p => makeItem(p, "pin")));
  list.hidden = false;
}

/* ---- recent searches ---- */
function loadRecents() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY)) || [];
  } catch (e) {
    return [];
  }
}

function saveRecent(place) {
  try {
    const rest = loadRecents().filter(r => !(r.lon === place.lon && r.lat === place.lat));
    localStorage.setItem(RECENT_KEY, JSON.stringify([place, ...rest].slice(0, 5)));
  } catch (e) {}
}

function showRecents() {
  const recents = loadRecents();
  if (!recents.length) return hideSuggestions();

  const list = document.getElementById("suggestions");
  list.replaceChildren(...recents.map(p => makeItem(p, "clock")));

  const clear = document.createElement("div");
  clear.className = "sugg-clear";
  clear.textContent = "Clear recent";
  clear.addEventListener("pointerdown", e => {
    e.preventDefault();
    try { localStorage.removeItem(RECENT_KEY); } catch (err) {}
    hideSuggestions();
  });
  list.appendChild(clear);
  list.hidden = false;
}

/* ---- choosing a place ---- */
async function selectPlace(place) {
  const box = document.getElementById("searchBox");
  box.value = place.name;
  box.blur(); // close keyboard on mobile
  hideSuggestions();
  lastSuggestions = [];

  destinationName = place.name;
  destination = [place.lon, place.lat];
  saveRecent(place);

  try {
    await buildRoute();
  } catch (e) {
    console.error(e);
    showNotification("Couldn't build the route");
  }
}

// Enter key / Go button: take the best match
async function searchDestination() {
  const q = document.getElementById("searchBox").value.trim();
  if (!q) return;

  clearTimeout(suggestTimer);
  if (suggestAbort) suggestAbort.abort();

  try {
    const places = await queryPlaces(q);
    if (!places.length) return showNotification("Not found");
    selectPlace(places[0]);
  } catch (e) {
    console.error(e);
    showNotification("Search failed. Check your connection.");
  }
}

/* ---------------- ROUTE ---------------- */
async function buildRoute() {
  if (!hasGpsFix) {
    showNotification("Waiting for GPS fix…");
  }

  const url =
    `https://router.project-osrm.org/route/v1/driving/` +
    `${userPos[0]},${userPos[1]};${destination[0]},${destination[1]}` +
    `?steps=true&geometries=geojson&overview=full`;

  const res = await fetch(url);
  const data = await res.json();

  if (data.code !== "Ok" || !data.routes || !data.routes.length) {
    alert("No route found");
    return;
  }

  const route = data.routes[0];

  routeSteps = route.legs[0].steps;
  stepIndex = 0;
  routeCoords = route.geometry.coordinates;
  routeDistance = route.distance;
  routeDuration = route.duration;

  drawRoute(route.geometry);
  updateLiveNav();
}

/* ---------------- DRAW ---------------- */
let routeData = { type: "FeatureCollection", features: [] };

// Called on every style load too, because switching the base map deletes custom layers
function ensureRouteLayer() {
  if (!map.getSource("route")) {
    map.addSource("route", { type: "geojson", data: routeData });
  }
  if (!map.getLayer("routeLine")) {
    map.addLayer({
      id: "routeLine",
      type: "line",
      source: "route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#00ff88",
        "line-width": 5
      }
    });
  }
}

function drawRoute(geometry) {
  routeData = { type: "Feature", properties: {}, geometry };

  try {
    ensureRouteLayer();
    map.getSource("route").setData(routeData);
  } catch (e) {
    // style is mid-swap; restoreLayers() will draw routeData once it has loaded
  }

  // Show the whole route; stop auto-follow so the next GPS tick doesn't undo this
  followUser = false;

  const bounds = new maplibregl.LngLatBounds();
  geometry.coordinates.forEach(c => bounds.extend(c));
  map.fitBounds(bounds, {
    padding: { top: 90, bottom: 160, left: 50, right: 50 }
  });
}

/* ---------------- LIVE NAV ---------------- */
function remainingRouteDistance() {
  if (!routeCoords.length) return getDistance(userPos, destination);

  // nearest route vertex to the user
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < routeCoords.length; i++) {
    const d = getDistance(userPos, routeCoords[i]);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }

  let total = bestDist;
  for (let i = best; i < routeCoords.length - 1; i++) {
    total += getDistance(routeCoords[i], routeCoords[i + 1]);
  }
  return total;
}

function updateLiveNav() {
  if (!destination) return;

  const dist = remainingRouteDistance();
  const straight = getDistance(userPos, destination);

  if (straight < 30) {
    setNavInfo("flag", `Arrived at ${destinationName}`);
    return;
  }

  const km = dist < 1000 ? `${Math.round(dist)} m` : `${(dist / 1000).toFixed(1)} km`;

  // Use the live speed when really moving, otherwise the route's average speed
  const liveSpeed = currentSpeed;
  const avgSpeed = routeDuration > 0 ? routeDistance / routeDuration : 10;
  const speed = liveSpeed > 2.5 ? liveSpeed : avgSpeed;

  const etaMin = Math.max(1, Math.round(dist / speed / 60));
  const eta =
    etaMin < 60 ? `${etaMin} min` : `${Math.floor(etaMin / 60)}h ${etaMin % 60}m`;

  setNavInfo("pin", `${destinationName} • ${km} • ETA ${eta}`);
}

/* ---------------- DISTANCE ---------------- */
function getDistance(a, b) {
  const R = 6371000;

  const lat1 = a[1] * Math.PI / 180;
  const lat2 = b[1] * Math.PI / 180;

  const dLat = (b[1] - a[1]) * Math.PI / 180;
  const dLon = (b[0] - a[0]) * Math.PI / 180;

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/* ---------------- BEARING ---------------- */
function getBearing(a, b) {
  const lat1 = a[1] * Math.PI / 180;
  const lon1 = a[0] * Math.PI / 180;
  const lat2 = b[1] * Math.PI / 180;
  const lon2 = b[0] * Math.PI / 180;

  const dLon = lon2 - lon1;

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

/* ---------------- CONTROLS ---------------- */
function centerUser() {
  followUser = true;

  map.easeTo({
    center: userPos,
    duration: 300,
    pitch: is3D ? 60 : 0,
    bearing: driveMode ? currentHeading : map.getBearing()
  });
}

// Car button: lock the camera on the user; the camera turns with the direction of travel
function toggleDrive() {
  driveMode = !driveMode;
  document.getElementById("driveBtn").classList.toggle("active", driveMode);

  if (driveMode) {
    followUser = true;
    map.easeTo({
      center: userPos,
      duration: 400,
      pitch: is3D ? 60 : 0,
      bearing: currentHeading
    });
    showNotification("Drive mode ON");
  } else {
    showNotification("Drive mode OFF");
  }
}

function resetNorth() {
  if (driveMode) toggleDrive(); // otherwise the next GPS tick would rotate the map back
  map.rotateTo(0);
  map.setPitch(is3D ? 60 : 0);
}

function toggleView() {
  is3D = !is3D;
  applyView();
  document.getElementById("viewBtn").textContent = is3D ? "3D" : "2D";
}

function applyView() {
  if (!map) return;
  map.setPitch(is3D ? 60 : 0);
}

/* ---------------- START ---------------- */
initMap();
