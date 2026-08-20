/* ==========================================
   AIRA AQI DASHBOARD — VANILLA JS
   ========================================== */

(function () {
  'use strict';

  /* ==========================================
     CONSTANTS & STATE
     ========================================== */
  const AQI_LEVELS = {
    good: { max: 50, label: 'Good', color: '#00e676' },
    moderate: { max: 100, label: 'Moderate', color: '#fbbf24' },
    unhealthy_s: { max: 150, label: 'Unhealthy (Sens.)', color: '#ff9800' },
    unhealthy: { max: 200, label: 'Unhealthy', color: '#ff9800' },
    very_unhealthy: { max: 300, label: 'Very Unhealthy', color: '#f44336' },
    hazardous: { max: 999, label: 'Hazardous', color: '#9c27b0' },
  };

  function getAQIInfo(aqi) {
    if (aqi <= 50) return AQI_LEVELS.good;
    if (aqi <= 100) return AQI_LEVELS.moderate;
    if (aqi <= 150) return AQI_LEVELS.unhealthy_s;
    if (aqi <= 200) return AQI_LEVELS.unhealthy;
    if (aqi <= 300) return AQI_LEVELS.very_unhealthy;
    return AQI_LEVELS.hazardous;
  }

  const API_BASE = window.location.origin + '/api';

  let state = {
    map: null,
    heatmapLayer: null,
    wardLayers: [],
    heatmapVisible: true,
    chart: null,
    detailChart: null,
    isExpanded: false,
    wardAlertData: [],
    geojson: null,
    geoJsonLayer: null,
    wardDataMap: {},     // { wardName: { aqi, pm25, pm10, no2, ... } }
    sseConnected: false,
    cityData: null       // { aqi, pm25, pm10, ... }
  };

  /* ==========================================
     EXPAND / COLLAPSE DETAIL PANEL
     ========================================== */
  function toggleExpanded() {
    state.isExpanded = !state.isExpanded;
    const main = document.querySelector('.main-content');
    const btn = document.getElementById('expand-btn');
    const mapCol = document.querySelector('.map-col');

    if (state.isExpanded) {
      main.classList.add('expanded');
      btn.classList.add('active');
      // Lazy-init detail chart on first open
      if (!state.detailChart) {
        initDetailChart();
      }
      updateDetailTimeLabel();
    } else {
      main.classList.remove('expanded');
      btn.classList.remove('active');
    }

    // Trigger Leaflet map resize after CSS transition ends
    mapCol.addEventListener('transitionend', function handler() {
      if (state.map) state.map.invalidateSize();
      mapCol.removeEventListener('transitionend', handler);
    });
  }

  /* ==========================================
     DETAIL PANEL — TIME LABEL
     ========================================== */
  function updateDetailTimeLabel() {
    const el = document.getElementById('dp-time-label');
    if (!el) return;
    const now = new Date();
    const opts = { hour: '2-digit', minute: '2-digit', weekday: 'short', month: 'short', day: 'numeric' };
    const parts = now.toLocaleString('en-US', opts).toUpperCase();
    el.textContent = parts;
  }

  /* ==========================================
     DETAIL CHART (Hourly AQI violet)
     ========================================== */
  function initDetailChart() {
    const ctx = document.getElementById('detailChart');
    if (!ctx) return;

    // Simulate 24h hourly AQI data with morning + evening peaks
    const hourlyData = Array.from({ length: 24 }, (_, i) => {
      let base = 60 + Math.random() * 20;
      if (i >= 6 && i <= 10) base += 80 + Math.random() * 40;   // morning rush
      if (i >= 17 && i <= 21) base += 100 + Math.random() * 50; // evening peak
      if (i >= 1 && i <= 4) base -= 20;                          // night dip
      return Math.max(20, Math.round(base));
    });

    const gradient = ctx.getContext('2d').createLinearGradient(0, 0, 0, ctx.offsetHeight || 120);
    gradient.addColorStop(0, 'rgba(139, 92, 246, 0.9)');
    gradient.addColorStop(1, 'rgba(139, 92, 246, 0.15)');

    state.detailChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: Array.from({ length: 24 }, (_, i) => i),
        datasets: [{
          data: hourlyData,
          backgroundColor: hourlyData.map(v =>
            v > 200 ? 'rgba(244, 67, 54, 0.8)' :
              v > 150 ? 'rgba(255, 152, 0, 0.8)' :
                v > 100 ? 'rgba(139, 92, 246, 0.85)' :
                  'rgba(139, 92, 246, 0.5)'
          ),
          borderRadius: 3,
          barPercentage: 0.7
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 800, easing: 'easeOutQuart' },
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: { display: false },
          y: { display: false, min: 0, max: 320 }
        }
      }
    });
  }

  /* ==========================================
     CHART.JS FORECAST INIT
     ========================================== */
  function initChart() {
    const ctx = document.getElementById('forecastChart');
    if (!ctx) return;

    // Faux 24h data resembling the reference chart
    const dataVals = Array.from({ length: 24 }, (_, i) => {
      let v = 40 + Math.random() * 20;
      if (i > 6 && i < 11) v += 30; // Morning peak
      if (i > 17 && i < 22) v += 40; // Evening peak
      return v;
    });

    const colors = dataVals.map(v => v > 100 ? '#ff6b35' : v > 50 ? '#fbbf24' : '#4ade80');

    state.chart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: Array.from({ length: 24 }, (_, i) => i),
        datasets: [{
          data: dataVals,
          backgroundColor: colors,
          borderRadius: 4,
          barPercentage: 0.6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: { display: false },
          y: { display: false, min: 0, max: 150 }
        }
      }
    });

    // Custom labels are done dynamically in HTML
  }

  /* ==========================================
     DOM UPDATES (Left Column Cards)
     ========================================== */
  function updateSidebarCards(data) {
    const info = getAQIInfo(data.aqi);

    // Update Forecast Card
    document.getElementById('fc-location-name').innerHTML = `${data.name} <svg viewBox="0 0 24 24" class="icon-sm" fill="none"><path d="M12 2L2 22l10-4 10 4L12 2z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;
    document.getElementById('fc-status').textContent = info.label;
    document.getElementById('fc-aqi-val').textContent = data.aqi;

    // Animate Top Circular Progress
    const pct = Math.min(data.aqi / 300, 1);
    const offset = 175.9 * (1 - pct);
    const ring = document.getElementById('fc-ring-progress');
    const dot = document.getElementById('fc-ring-dot');
    if (ring && dot) {
      ring.style.strokeDashoffset = offset;
      ring.setAttribute('stroke', info.color);
      dot.style.transform = `rotate(${pct * 360}deg)`;
      dot.setAttribute('fill', info.color);
    }

    // AQI Action Plan card is locked to NDMC CHARGE 3 — do not overwrite here

    // Pollutant values for detail panel
    const pm25 = data.pm25 != null ? Math.round(data.pm25) : Math.round(data.aqi * 0.75);
    const pm10 = data.pm10 != null ? Math.round(data.pm10) : Math.round(data.aqi * 0.98);
    const no2 = data.no2 != null ? Math.round(data.no2) : Math.round(data.aqi * 0.32);
    const o3 = data.o3 != null ? Math.round(data.o3) : Math.round(data.aqi * 0.08);
    const so2 = data.so2 != null ? Math.round(data.so2) : 0;
    const co = data.co != null ? Math.round(data.co) : 0;

    // ------ Sync Detail Panel ------
    const cityName = data.name.replace('WARD: ', '').split('\u2014')[0].trim();

    const setEl = (id, val) => { const e = document.getElementById(id); if (e) e.textContent = val; };
    const locEl = document.getElementById('dp-location');
    if (locEl) locEl.innerHTML = `${cityName} <svg class="icon-sm" viewBox="0 0 24 24" fill="none"><path d="M12 2L2 22l10-4 10 4L12 2z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;
    setEl('dp-condition', info.label);
    setEl('dp-aqi-num', data.aqi);
    setEl('dp-p-aqi', data.aqi);
    setEl('dp-p-no2', no2);
    setEl('dp-p-pm25', pm25);
    setEl('dp-p-pm10', pm10);
    setEl('dp-p-o3', o3);

    const badge = document.querySelector('.dp-aqi-badge');
    if (badge) {
      badge.style.borderColor = info.color + '80';
      badge.style.boxShadow = `0 0 24px ${info.color}40, inset 0 0 16px ${info.color}15`;
      badge.style.background = info.color + '18';
    }
    const numEl = document.getElementById('dp-aqi-num');
    if (numEl) numEl.style.color = info.color;

    // Update forecast card time
    const timeEl = document.getElementById('fc-time');
    if (timeEl) {
      const now = new Date();
      timeEl.textContent = now.toLocaleString('en-IN', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      }) + ', local time';
    }
  }

  /* ==========================================
     MAP — LEAFLET + HEATMAP
     ========================================== */
  function getPolygonCentroid(coords) {
    let ring = coords;
    while (Array.isArray(ring[0]) && Array.isArray(ring[0][0])) { ring = ring[0]; }
    let sumLat = 0, sumLng = 0, count = 0;
    for (const point of ring) { sumLng += point[0]; sumLat += point[1]; count++; }
    return [sumLat / count, sumLng / count];
  }

  async function initMap() {
    state.map = L.map('map', { center: [28.6139, 77.2090], zoom: 10, zoomControl: false, attributionControl: false, zoomSnap: 0.5 });
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { subdomains: 'abcd', maxZoom: 19 }).addTo(state.map);

    try {
      const response = await fetch('Delhi_Boundary.geojson');
      state.geojson = await response.json();

      // Create GeoJSON layer (initially neutral gray)
      state.geoJsonLayer = L.geoJSON(state.geojson, {
        style: function (feature) {
          const aqi = feature.properties.liveAqi || 0;
          const info = aqi > 0 ? getAQIInfo(aqi) : { color: '#475569' };
          return { color: info.color, weight: 1, opacity: 0.8, fillColor: info.color, fillOpacity: 0.15 };
        },
        onEachFeature: function (feature, layer) {
          const wardName = feature.properties.Ward_Name || 'Unknown Ward';

          layer.on({
            mouseover: function (e) {
              const rect = e.target;
              rect.setStyle({ fillOpacity: 0.4, weight: 2 });
              rect.bringToFront();

              const wd = state.wardDataMap[wardName];
              if (wd) {
                updateSidebarCards({
                  name: "WARD: " + wardName,
                  aqi: wd.aqi,
                  pm25: wd.pm25,
                  pm10: wd.pm10,
                  no2: wd.no2,
                  o3: wd.o3,
                  so2: wd.so2,
                  co: wd.co,
                  dominant: wd.dominant || 'PM2.5'
                });
              } else {
                updateSidebarCards({
                  name: "WARD: " + wardName,
                  aqi: feature.properties.liveAqi || 0,
                  dominant: feature.properties.dominant || 'PM2.5'
                });
              }
            },
            mouseout: function (e) {
              state.geoJsonLayer.resetStyle(e.target);
            }
          });
          state.wardLayers.push(layer);
        }
      }).addTo(state.map);

      // Compute centroids for heatmap use
      state.geojson.features.forEach(feature => {
        if (feature.geometry && feature.geometry.coordinates) {
          feature.properties.center = getPolygonCentroid(feature.geometry.coordinates);
        }
      });

      // Try to fetch live data from backend
      await fetchLiveData();

      // Connect SSE for real-time updates
      connectSSE();

    } catch (error) {
      console.error("GeoJSON/API load error:", error);
    }
  }

  /* ==========================================
     LIVE DATA FETCH FROM BACKEND
     ========================================== */
  async function fetchLiveData() {
    try {
      const resp = await fetch(API_BASE + '/wards');
      const json = await resp.json();
      if (json.status === 'ok' && json.wards && json.wards.length > 0) {
        applyWardData(json.wards, json.city);
        console.log('[AIRA] Live data loaded:', json.wards.length, 'wards');
        updateLiveIndicator(true);
      } else {
        console.warn('[AIRA] No live data yet — backend may be fetching');
        updateLiveIndicator(false);
      }
    } catch (err) {
      console.warn('[AIRA] Backend not available:', err.message);
      updateLiveIndicator(false);
    }
  }

  /* ==========================================
     APPLY WARD DATA TO MAP + CARDS
     ========================================== */
  function applyWardData(wards, cityAvg) {
    state.wardAlertData = [];
    state.wardDataMap = {};

    let totalAqi = 0, validCount = 0;
    const heatPoints = [];

    // Build ward lookup
    wards.forEach(w => {
      state.wardDataMap[w.ward_name] = w;
      state.wardAlertData.push({
        name: w.ward_name,
        aqi: w.aqi || 0,
        pm25: w.pm25 || 0,
        no2: w.no2 || 0,
        dominant: w.dominant || 'PM2.5'
      });
    });

    // Update GeoJSON features  with live data
    if (state.geojson) {
      state.geojson.features.forEach(feature => {
        const wName = feature.properties.Ward_Name || '';
        const wd = state.wardDataMap[wName];
        if (wd) {
          feature.properties.liveAqi = wd.aqi;
          feature.properties.dominant = wd.dominant || 'PM2.5';
          totalAqi += wd.aqi;
          validCount++;
        }

        if (feature.properties.center) {
          const center = feature.properties.center;
          const aqi = wd ? wd.aqi : 0;
          const intensity = Math.min(aqi / 350, 1.0);
          if (intensity > 0) {
            heatPoints.push([center[0], center[1], intensity]);
            for (let i = 0; i < 5; i++) {
              heatPoints.push([
                center[0] + (Math.random() - 0.5) * 0.03,
                center[1] + (Math.random() - 0.5) * 0.03,
                intensity * (0.4 + Math.random() * 0.5)
              ]);
            }
          }
        }
      });
    }

    // Restyle GeoJSON layer
    if (state.geoJsonLayer) {
      state.geoJsonLayer.setStyle(function (feature) {
        const aqi = feature.properties.liveAqi || 0;
        const info = aqi > 0 ? getAQIInfo(aqi) : { color: '#475569' };
        return { color: info.color, weight: 1, opacity: 0.8, fillColor: info.color, fillOpacity: 0.15 };
      });
    }

    // Update heatmap
    if (state.heatmapLayer) {
      state.heatmapLayer.remove();
    }
    if (L.heatLayer && heatPoints.length > 0) {
      state.heatmapLayer = L.heatLayer(heatPoints, {
        radius: 35, blur: 25, maxZoom: 13, minOpacity: 0.3,
        gradient: { 0: '#00e676', 0.3: '#fbbf24', 0.5: '#ff9800', 0.75: '#f44336', 1: '#9c27b0' }
      });
      if (state.heatmapVisible) state.heatmapLayer.addTo(state.map);
    }

    // Update sidebar with city average
    const avg = cityAvg || {
      aqi: validCount > 0 ? Math.round(totalAqi / validCount) : 0,
      dominant: 'PM2.5'
    };
    state.cityData = avg;

    updateSidebarCards({
      name: "DELHI NCR — ALL WARDS",
      aqi: avg.aqi || 0,
      pm25: avg.pm25,
      pm10: avg.pm10,
      no2: avg.no2,
      o3: avg.o3,
      so2: avg.so2,
      co: avg.co,
      dominant: avg.dominant || 'PM2.5'
    });

    // Update forecast chart with real data if available
    fetchForecastData();
  }

  /* ==========================================
     FORECAST CHART — REAL DATA
     ========================================== */
  async function fetchForecastData() {
    try {
      const resp = await fetch(API_BASE + '/city-history?days=7');
      const json = await resp.json();
      if (json.status === 'ok' && json.data && json.data.length > 1) {
        updateForecastChart(json.data);
      }
    } catch (_) { /* keep existing chart */ }
  }

  function updateForecastChart(historyData) {
    if (!state.chart) return;
    const vals = historyData.map(d => d.aqi || 0);
    const colors = vals.map(v => v > 200 ? '#f44336' : v > 100 ? '#ff6b35' : v > 50 ? '#fbbf24' : '#4ade80');
    state.chart.data.labels = historyData.map((_, i) => i);
    state.chart.data.datasets[0].data = vals;
    state.chart.data.datasets[0].backgroundColor = colors;
    state.chart.update('none');
  }

  /* ==========================================
     SSE (Server-Sent Events) — REAL-TIME
     ========================================== */
  function connectSSE() {
    try {
      const es = new EventSource(API_BASE + '/events');

      es.addEventListener('connected', () => {
        state.sseConnected = true;
        console.log('[AIRA] SSE connected');
        updateLiveIndicator(true);
      });

      es.addEventListener('ward-update', (e) => {
        try {
          const payload = JSON.parse(e.data);
          if (payload.wards) {
            applyWardData(payload.wards, payload.city || null);
            console.log('[AIRA] Real-time update:', payload.wards.length, 'wards');
            // Re-render alerts if on that page
            if (window.renderAlerts) window.renderAlerts();
          }
        } catch (err) {
          console.error('[AIRA] SSE parse error:', err);
        }
      });

      es.addEventListener('ping', () => { /* heartbeat */ });

      es.onerror = () => {
        state.sseConnected = false;
        updateLiveIndicator(false);
        // EventSource auto-reconnects
      };
    } catch (_) {
      console.warn('[AIRA] SSE not available');
    }
  }

  function updateLiveIndicator(live) {
    const dot = document.querySelector('.sidebar-status .status-dot');
    const label = document.querySelector('.sidebar-status span');
    if (dot) {
      dot.classList.toggle('online', live);
      dot.classList.toggle('offline', !live);
    }
    if (label) label.textContent = live ? 'Live' : 'Offline';
  }

  window.mapZoomIn = () => state.map?.zoomIn();
  window.mapZoomOut = () => state.map?.zoomOut();
  window.toggleExpanded = toggleExpanded;
  window.getWardAlertData = () => state.wardAlertData;
  window.toggleHeatmap = () => {
    if (!state.heatmapLayer) return;
    state.heatmapVisible = !state.heatmapVisible;
    const lbl = document.getElementById('heatmap-toggle-lbl');

    if (state.heatmapVisible) {
      state.heatmapLayer.addTo(state.map);
      if (lbl) lbl.textContent = '🗺️ Ward View';
    } else {
      state.heatmapLayer.remove();
      if (lbl) lbl.textContent = '🌡️ Heatmap';
    }
  };

  /* ==========================================
     GEMINI RECOMMENDATIONS
     ========================================== */
  const DEFAULT_WARD = 'NDMC CHARGE 3';

  async function fetchRecommendations() {
    const wardName = DEFAULT_WARD;

    const card = document.getElementById('reco-card');
    if (!card) return;

    try {
      const resp = await fetch(API_BASE + '/recommendations?ward=' + encodeURIComponent(wardName));
      const json = await resp.json();
      if (json.status !== 'ok') throw new Error(json.message);
      renderRecommendations(json);
    } catch (err) {
      console.error('[AIRA] Recommendations error:', err);
      // Show fallback content
      const headline = document.getElementById('reco-headline');
      if (headline) headline.textContent = 'Unable to load — retrying soon';
    }
  }

  function renderRecommendations(data) {
    const info = getAQIInfo(data.aqi || 0);
    function clean(s) { return (s || '').replace(/\*+/g, ''); }

    // Headline + summary
    const hl = document.getElementById('reco-headline');
    if (hl) hl.textContent = clean(data.headline) || `AQI ${data.aqi} ${info.label}`;

    const summary = document.getElementById('reco-summary');
    if (summary) summary.textContent = clean(data.summary) || '';

    // Confidence
    const confBadge = document.getElementById('reco-conf-badge');
    const confVal = document.getElementById('reco-conf-val');
    if (confVal) confVal.textContent = data.confidence || '—';

    // AQI pill
    const pill = document.getElementById('reco-aqi-pill');
    if (pill) pill.style.borderColor = info.color + '60';
    const aqiVal = document.getElementById('aqi-card-val');
    if (aqiVal) { aqiVal.textContent = data.aqi || '—'; aqiVal.style.color = info.color; }

    // Location
    const loc = document.getElementById('aqi-card-location');
    if (loc) loc.textContent = '📍 WARD: ' + DEFAULT_WARD;

    // Alerts (time-sensitive, from reports)
    const alertsEl = document.getElementById('reco-alerts');
    if (alertsEl) {
      if (data.alerts && data.alerts.length > 0) {
        alertsEl.innerHTML = data.alerts.map(a =>
          `<div class="reco-alert-item">
            <span class="reco-alert-icon">⚠</span>
            <span class="reco-alert-text">${clean(a.text)}</span>
            ${a.timeLeft ? `<span class="reco-alert-time">${a.timeLeft}</span>` : ''}
          </div>`
        ).join('');
      } else {
        alertsEl.innerHTML = '';
      }
    }

    // Outdoor guidelines
    const outdoorEl = document.getElementById('reco-outdoor');
    if (outdoorEl && data.outdoor) {
      outdoorEl.innerHTML = data.outdoor.map(g =>
        `<li><strong>${clean(g.title)}:</strong> ${clean(g.detail)}</li>`
      ).join('');
    }

    // Indoor guidelines
    const indoorEl = document.getElementById('reco-indoor');
    if (indoorEl && data.indoor) {
      indoorEl.innerHTML = data.indoor.map(g =>
        `<li><strong>${clean(g.title)}:</strong> ${clean(g.detail)}</li>`
      ).join('');
    }

    // Footer meta
    const meta = document.getElementById('reco-meta');
    if (meta) {
      const reportNote = data.reportCount > 0 ? ` · ${data.reportCount} active report${data.reportCount > 1 ? 's' : ''}` : '';
      meta.textContent = `Based on local data & map pins${reportNote}`;
    }

    // Pulse ring color
    const ring = document.getElementById('aqi-pulse-ring');
    if (ring) ring.style.borderColor = info.color;
  }

  window.refreshRecommendations = function () {
    const btn = document.querySelector('.reco-refresh-btn');
    if (btn) { btn.classList.add('spinning'); setTimeout(() => btn.classList.remove('spinning'), 1500); }
    fetchRecommendations();
  };

  /* ==========================================
     BOOTSTRAP
     ========================================== */
  document.addEventListener('DOMContentLoaded', () => {
    initChart();
    initMap().then(() => {
      if (window.initReports) window.initReports(state.map);
      // Fetch recommendations for NDMC CHARGE 3 only
      setTimeout(() => fetchRecommendations(), 3000);
      // Auto-refresh every 5 min
      setInterval(() => fetchRecommendations(), 5 * 60 * 1000);
    });
  });

  /* ==========================================
     CIVIC MONITORING & MITIGATION
     ========================================== */
  let civicState = {
    map: null,
    geoJsonLayer: null,
    hotspotMarkers: [],
    summaryData: null,
    initialized: false
  };

  window.renderCivicDashboard = async function () {
    try {
      // Fetch ward summary
      const sumResp = await fetch(API_BASE + '/civic/ward-summary');
      const sumJson = await sumResp.json();
      if (sumJson.status !== 'ok') throw new Error(sumJson.message);
      civicState.summaryData = sumJson;

      // Render all panels
      renderCivicStats(sumJson);
      renderRiskWards(sumJson.top5);
      populateWardSelector(sumJson.allWards);

      // Auto-fetch directives for top risk ward
      if (sumJson.top5.length > 0) {
        fetchCivicDirectives(sumJson.top5[0].ward_name);
      }

      // Render timeline from active reports
      const reportsResp = await fetch(API_BASE + '/reports');
      const reportsJson = await reportsResp.json();
      if (reportsJson.reports) renderTimeline(reportsJson.reports);

      // Init civic map
      if (!civicState.initialized) {
        setTimeout(() => initCivicMap(sumJson), 100);
        civicState.initialized = true;
      } else {
        updateCivicMap(sumJson);
      }

      // Update timestamp
      const ts = document.getElementById('ci-timestamp');
      if (ts) ts.textContent = `Last updated: ${new Date().toLocaleTimeString()} • ${sumJson.stats.totalWards} wards analyzed`;

    } catch (err) {
      console.error('[Civic] Dashboard error:', err);
    }
  };

  function renderCivicStats(data) {
    const grap = data.stats.currentGRAP;
    const grapEl = document.getElementById('ci-grap-stage');
    if (grapEl) {
      grapEl.textContent = grap.stage === '0' ? '—' : grap.stage;
      grapEl.style.color = grap.color;
      grapEl.style.textShadow = `0 0 20px ${grap.color}80`;
    }

    const severe = document.getElementById('ci-severe-count');
    if (severe) severe.textContent = data.stats.severeCount;

    const hotspot = document.getElementById('ci-hotspot-count');
    if (hotspot) hotspot.textContent = data.stats.hotspotCount;

    const reports = document.getElementById('ci-reports-count');
    if (reports) reports.textContent = data.stats.activeReports;
  }

  function renderRiskWards(top5) {
    const list = document.getElementById('ci-risk-list');
    if (!list) return;

    if (top5.length === 0) {
      list.innerHTML = '<div class="ci-loading">No ward data available yet</div>';
      return;
    }

    list.innerHTML = top5.map((w, i) => {
      const trendArrow = w.trend === 'rising' ? '↑' : w.trend === 'falling' ? '↓' : '→';
      const trendColor = w.trend === 'rising' ? '#ef4444' : w.trend === 'falling' ? '#4ade80' : '#fbbf24';
      const scoreColor = w.riskScore >= 70 ? '#ef4444' : w.riskScore >= 40 ? '#f97316' : '#4ade80';
      const grapColor = w.grapStage.color;
      const sourceLabel = w.sources.length > 0 ? w.sources[0].source : 'N/A';
      const sourceIcon = w.sources.length > 0 ? w.sources[0].icon : '🌫️';

      let predict = '';
      if (w.predictedBreachMins && w.aqi < 300) {
        const hrs = Math.floor(w.predictedBreachMins / 60);
        const mins = w.predictedBreachMins % 60;
        predict = `<span class="ci-risk-pill" style="color:#ef4444;border-color:rgba(239,68,68,0.3);background:rgba(239,68,68,0.06)">⏱️ Breach in ${hrs}h ${mins}m</span>`;
      }

      return `<div class="ci-risk-card" onclick="fetchCivicDirectives('${w.ward_name}')" style="animation-delay:${i * 0.05}s">
        <div class="ci-risk-rank">#${i + 1}</div>
        <div class="ci-risk-info">
          <div class="ci-risk-name">${w.ward_name}</div>
          <div class="ci-risk-meta">
            <span class="ci-risk-pill" style="color:${grapColor};border-color:${grapColor}40;background:${grapColor}10">GRAP ${w.grapStage.stage}</span>
            <span class="ci-risk-pill" style="color:${trendColor};border-color:${trendColor}40;background:${trendColor}10">AQI ${w.aqi} <span class="ci-trend-arrow" style="color:${trendColor}">${trendArrow}</span></span>
            <span class="ci-risk-pill" style="color:#94a3b8;border-color:rgba(148,163,184,0.2);background:rgba(148,163,184,0.06)">${sourceIcon} ${sourceLabel}</span>
            ${predict}
            ${w.sensorCorroborated ? '<span class="ci-risk-pill" style="color:#4ade80;border-color:rgba(74,222,128,0.3);background:rgba(74,222,128,0.06)">✓ Sensor Verified</span>' : ''}
          </div>
        </div>
        <div>
          <div class="ci-risk-score" style="color:${scoreColor}">${w.riskScore}</div>
          <div class="ci-risk-score-lbl">Risk Score</div>
        </div>
      </div>`;
    }).join('');
  }

  function populateWardSelector(wards) {
    const select = document.getElementById('ci-ward-select');
    if (!select || select.options.length > 1) return; // Only populate once

    wards.forEach(w => {
      const opt = document.createElement('option');
      opt.value = w.ward_name;
      opt.textContent = `${w.ward_name} (AQI: ${w.aqi})`;
      select.appendChild(opt);
    });
  }

  window.fetchCivicDirectives = async function (wardName) {
    if (!wardName) return;

    // Update selector
    const select = document.getElementById('ci-ward-select');
    if (select) select.value = wardName;

    const list = document.getElementById('ci-directives-list');
    if (list) list.innerHTML = '<div class="ci-loading">Generating directives...</div>';

    try {
      const resp = await fetch(API_BASE + '/civic/directives?ward=' + encodeURIComponent(wardName));
      const json = await resp.json();
      if (json.status !== 'ok') throw new Error(json.message);

      renderDirectivesCards(json);
    } catch (err) {
      console.error('[Civic] Directives error:', err);
      if (list) list.innerHTML = '<div class="ci-loading">Failed to load directives</div>';
    }
  };

  function renderDirectivesCards(data) {
    const list = document.getElementById('ci-directives-list');
    if (!list) return;

    const priorityColors = {
      critical: { color: '#ef4444', bg: 'rgba(239,68,68,0.08)', border: 'rgba(239,68,68,0.3)' },
      high: { color: '#f97316', bg: 'rgba(249,115,22,0.08)', border: 'rgba(249,115,22,0.3)' },
      medium: { color: '#fbbf24', bg: 'rgba(251,191,36,0.08)', border: 'rgba(251,191,36,0.3)' }
    };

    if (!data.directives || data.directives.length === 0) {
      list.innerHTML = '<div class="ci-loading">No directives generated for this ward</div>';
      return;
    }

    list.innerHTML = data.directives.map((d, i) => {
      const p = priorityColors[d.priority] || priorityColors.medium;
      return `<div class="ci-dir-card" style="animation-delay:${i * 0.06}s">
        <div class="ci-dir-strip" style="background:${p.color}"></div>
        <div class="ci-dir-body">
          <div class="ci-dir-top">
            <span class="ci-dir-priority" style="color:${p.color};background:${p.bg};border-color:${p.border}">${d.priority.toUpperCase()}</span>
            <span class="ci-dir-dept">${d.department || 'DPCC'}</span>
          </div>
          <div class="ci-dir-action">${d.action}</div>
          <div class="ci-dir-detail">${d.detail}</div>
        </div>
      </div>`;
    }).join('');

    // Escalation
    const escEl = document.getElementById('ci-escalation');
    if (escEl) {
      if (data.escalation) {
        escEl.textContent = '⚠ ESCALATION: ' + data.escalation;
        escEl.style.display = 'block';
      } else {
        escEl.style.display = 'none';
      }
    }
  }

  function renderTimeline(reports) {
    const timeline = document.getElementById('ci-timeline');
    if (!timeline) return;

    if (!reports || reports.length === 0) {
      timeline.innerHTML = '<div class="ci-loading">No active incidents</div>';
      return;
    }

    // Sort newest first, take up to 8
    const sorted = reports.slice(0, 8);
    const REPORT_EXPIRY = { burning: 2, vehicle: 2, industrial: 6, construction: 6, other: 3 };
    const POLL_MINS = 12;
    const now = Date.now();
    const catIcons = { burning: '🔥', vehicle: '🚗', industrial: '🏭', construction: '⚠', other: '📋' };

    timeline.innerHTML = sorted.map((r, i) => {
      const created = new Date(r.created_at + 'Z').getTime();
      const ageMins = Math.round((now - created) / 60000);
      const expiryHrs = REPORT_EXPIRY[r.category] || 3;
      const pollOpen = ageMins < POLL_MINS;
      const expired = ageMins > expiryHrs * 60;
      const verified = r.confidence && r.confidence >= 70;

      // Determine stage and color
      let stage, stageColor;
      if (expired) { stage = 'EXPIRED'; stageColor = '#475569'; }
      else if (verified) { stage = 'VERIFIED'; stageColor = '#4ade80'; }
      else if (pollOpen) { stage = 'POLLING'; stageColor = '#0ea5e9'; }
      else { stage = 'ACTIVE'; stageColor = '#f97316'; }

      const timeStr = ageMins < 60 ? `${ageMins}m ago` : `${Math.round(ageMins / 60)}h ago`;
      const icon = catIcons[r.category] || '📋';
      const isLast = i === sorted.length - 1;

      return `<div class="ci-tl-item">
        <div class="ci-tl-dot-col">
          <div class="ci-tl-dot" style="border-color:${stageColor}"></div>
          ${!isLast ? '<div class="ci-tl-line"></div>' : ''}
        </div>
        <div class="ci-tl-content">
          <div class="ci-tl-label" style="color:${stageColor}">${icon} ${stage} — ${r.category.toUpperCase()}</div>
          <div class="ci-tl-desc">${r.description || 'No description'}</div>
          <div class="ci-tl-time">${timeStr} • ${r.lat.toFixed(3)}, ${r.lng.toFixed(3)}</div>
        </div>
      </div>`;
    }).join('');
  }

  window.refreshCivicDashboard = function () {
    window.renderCivicDashboard();
  };

  /* ---- Civic Map ---- */
  function initCivicMap(summaryData) {
    const mapEl = document.getElementById('civic-map');
    if (!mapEl) return;

    civicState.map = L.map('civic-map', {
      center: [28.6139, 77.2090],
      zoom: 10,
      zoomControl: false,
      attributionControl: false,
      zoomSnap: 0.5
    });

    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      subdomains: 'abcd', maxZoom: 19
    }).addTo(civicState.map);

    // Load GeoJSON if available
    if (state.geojson) {
      renderCivicGeoJson(summaryData);
    } else {
      fetch('Delhi_Boundary.geojson')
        .then(r => r.json())
        .then(geojson => {
          state.geojson = geojson;
          renderCivicGeoJson(summaryData);
        })
        .catch(e => console.error('[Civic] GeoJSON load error:', e));
    }
  }

  function renderCivicGeoJson(summaryData) {
    // Build a lookup from allWards
    const wardLookup = {};
    if (summaryData.allWards) {
      summaryData.allWards.forEach(w => { wardLookup[w.ward_name] = w; });
    }

    civicState.geoJsonLayer = L.geoJSON(state.geojson, {
      style: function (feature) {
        const wName = feature.properties.Ward_Name || '';
        const w = wardLookup[wName];
        if (!w) return { color: '#475569', weight: 1, opacity: 0.5, fillColor: '#475569', fillOpacity: 0.1 };

        // Color by risk score
        let fillColor = '#4ade80';
        if (w.riskScore >= 70) fillColor = '#ef4444';
        else if (w.riskScore >= 50) fillColor = '#f97316';
        else if (w.riskScore >= 30) fillColor = '#fbbf24';

        return {
          color: fillColor,
          weight: 1,
          opacity: 0.8,
          fillColor: fillColor,
          fillOpacity: 0.2
        };
      },
      onEachFeature: function (feature, layer) {
        const wName = feature.properties.Ward_Name || '';
        const w = wardLookup[wName];

        layer.on('mouseover', function (e) {
          e.target.setStyle({ fillOpacity: 0.45, weight: 2 });
          e.target.bringToFront();

          // Update source panel
          if (w) {
            const srcEl = document.getElementById('ci-source-list');
            if (srcEl) {
              srcEl.innerHTML = `<div style="font-size:13px;font-weight:800;color:#e2e8f0;margin-bottom:6px">${wName} — AQI ${w.aqi}</div>` +
                w.sources.map(s => {
                  const confColor = s.confidence === 'High' ? '#4ade80' : '#fbbf24';
                  return `<div class="ci-source-item">
                    <span class="ci-source-icon">${s.icon}</span>
                    <span class="ci-source-name">${s.source}</span>
                    <span class="ci-source-conf" style="color:${confColor};border-color:${confColor}40;background:${confColor}10">${s.confidence}</span>
                  </div>`;
                }).join('');
            }
          }
        });

        layer.on('mouseout', function (e) {
          civicState.geoJsonLayer.resetStyle(e.target);
        });

        layer.on('click', function () {
          if (w) fetchCivicDirectives(w.ward_name);
        });
      }
    }).addTo(civicState.map);

    // Add hotspot markers
    addHotspotMarkers(summaryData);
  }

  function addHotspotMarkers(summaryData) {
    // Clear old markers
    civicState.hotspotMarkers.forEach(m => civicState.map.removeLayer(m));
    civicState.hotspotMarkers = [];

    if (!summaryData.allWards || !state.geojson) return;

    // Find wards that are hotspots (riskScore >= 70) and get their centroids
    summaryData.allWards.forEach(w => {
      if (w.riskScore < 60) return;

      // Find matching GeoJSON feature and compute centroid
      const feature = state.geojson.features.find(f =>
        (f.properties.Ward_Name || '') === w.ward_name
      );
      if (!feature) return;

      const coords = feature.geometry.type === 'MultiPolygon'
        ? feature.geometry.coordinates[0][0]
        : feature.geometry.coordinates[0];

      let cx = 0, cy = 0;
      coords.forEach(c => { cx += c[0]; cy += c[1]; });
      cx /= coords.length;
      cy /= coords.length;

      const marker = L.marker([cy, cx], {
        icon: L.divIcon({
          className: '',
          html: `<div class="ci-hotspot-marker">${w.riskScore >= 70 ? '🔥' : '⚠️'}</div>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        })
      }).addTo(civicState.map);

      marker.bindTooltip(`${w.ward_name}: Risk ${w.riskScore}`, {
        className: '',
        direction: 'top',
        offset: [0, -8]
      });

      civicState.hotspotMarkers.push(marker);
    });
  }

  function updateCivicMap(summaryData) {
    if (!civicState.geoJsonLayer) return;

    const wardLookup = {};
    summaryData.allWards.forEach(w => { wardLookup[w.ward_name] = w; });

    civicState.geoJsonLayer.setStyle(function (feature) {
      const wName = feature.properties.Ward_Name || '';
      const w = wardLookup[wName];
      if (!w) return { color: '#475569', weight: 1, opacity: 0.5, fillColor: '#475569', fillOpacity: 0.1 };

      let fillColor = '#4ade80';
      if (w.riskScore >= 70) fillColor = '#ef4444';
      else if (w.riskScore >= 50) fillColor = '#f97316';
      else if (w.riskScore >= 30) fillColor = '#fbbf24';

      return { color: fillColor, weight: 1, opacity: 0.8, fillColor, fillOpacity: 0.2 };
    });

    addHotspotMarkers(summaryData);
  }

})();
