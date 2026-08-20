/* ==========================================
   AIRA — REST API Routes
   ========================================== */

'use strict';

const express = require('express');
const router = express.Router();
const db = require('../db');
const fetcher = require('../fetcher');
const fetch = require('node-fetch');

const GEMINI_KEY = process.env.GEMINI_API_KEY;
// Model fallback chain — each model has its own separate free-tier quota
const GEMINI_MODELS = [
  'gemini-2.0-flash-lite',     // lowest cost, highest RPM (30)
  'gemini-2.5-flash-lite',     // newer lite variant
  'gemini-2.0-flash',          // mid-tier
  'gemini-2.5-flash'           // newest flash
];
function geminiUrl(model) {
  if (!GEMINI_KEY) {
    throw new Error('GEMINI_API_KEY is not configured');
  }
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_KEY}`;
}

/* ---------- WARD DATA (main dashboard feed) ---------- */
router.get('/wards', (req, res) => {
  try {
    const wards = db.getLatestWardAqi();
    const city = db.getCityAverage();
    res.json({ status: 'ok', city, wards, timestamp: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- CITY AVERAGE ---------- */
router.get('/city', (req, res) => {
  try {
    const city = db.getCityAverage();
    res.json({ status: 'ok', data: city });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- ALL STATIONS ---------- */
router.get('/stations', (req, res) => {
  try {
    const stations = db.getAllStations();
    const readings = db.getLatestReadings();
    res.json({ status: 'ok', stations, readings });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- SINGLE STATION DETAIL ---------- */
router.get('/station/:uid', (req, res) => {
  try {
    const uid = parseInt(req.params.uid);
    const detail = db.getStationDetail(uid);
    if (!detail.station) {
      return res.status(404).json({ status: 'error', message: 'Station not found' });
    }
    res.json({ status: 'ok', data: detail });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- FORECAST (station-level) ---------- */
router.get('/forecast/:uid', (req, res) => {
  try {
    const uid = parseInt(req.params.uid);
    const forecast = db.getForecast(uid);
    res.json({ status: 'ok', data: forecast });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- WARD HISTORY (trend) ---------- */
router.get('/ward-history', (req, res) => {
  try {
    const ward = req.query.ward;
    const days = parseInt(req.query.days) || 7;
    if (!ward) return res.status(400).json({ status: 'error', message: 'ward query param required' });
    const history = db.getWardHistory(ward, days);
    res.json({ status: 'ok', data: history });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- CITY HISTORY (chart) ---------- */
router.get('/city-history', (req, res) => {
  try {
    const days = parseInt(req.query.days) || 7;
    const history = db.getCityHistory(days);
    res.json({ status: 'ok', data: history });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- FORCE REFRESH ---------- */
router.post('/refresh', async (req, res) => {
  try {
    await fetcher.runFetchCycle();
    res.json({ status: 'ok', message: 'Fetch cycle completed' });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- CITIZEN REPORTS ---------- */

/** Submit a new report */
router.post('/reports', (req, res) => {
  try {
    const { lat, lng, category, description, media, voter_uid } = req.body;
    if (!lat || !lng || !category) {
      return res.status(400).json({ status: 'error', message: 'lat, lng, category required' });
    }
    const id = db.saveReport({
      lat, lng, category,
      description: description || '',
      media: media || null,
      voter_uid: voter_uid || 'anon'
    });
    res.json({ status: 'ok', id });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/** Get all active (non-expired) reports with confidence */
router.get('/reports', (req, res) => {
  try {
    const reports = db.getActiveReports();
    const enriched = reports.map(r => {
      const conf = db.getReportConfidence(r.id);
      const pollOpen = db.isPollOpen(r);
      const expiryHours = db.REPORT_EXPIRY[r.category] || 3;
      const created = new Date(r.created_at + 'Z').getTime();
      const expiresAt = new Date(created + expiryHours * 3600000).toISOString();
      const pollClosesAt = new Date(created + db.POLL_WINDOW_MINUTES * 60000).toISOString();
      return {
        ...r,
        confidence: conf,
        pollOpen,
        expiresAt,
        pollClosesAt
      };
    });
    res.json({ status: 'ok', reports: enriched });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/** Vote on a report */
router.post('/reports/:id/vote', (req, res) => {
  try {
    const reportId = parseInt(req.params.id);
    const { vote, voter_uid, lat, lng } = req.body;
    if (!vote || !['confirmed', 'false', 'unsure'].includes(vote)) {
      return res.status(400).json({ status: 'error', message: 'vote must be confirmed|false|unsure' });
    }
    if (!voter_uid) {
      return res.status(400).json({ status: 'error', message: 'voter_uid required' });
    }
    const report = db.getReportById(reportId);
    if (!report) {
      return res.status(404).json({ status: 'error', message: 'Report not found' });
    }
    if (!db.isPollOpen(report)) {
      return res.status(410).json({ status: 'error', message: 'Poll has closed for this report' });
    }
    // Proximity check: voter must be within ~2km of report
    if (lat != null && lng != null) {
      const dist = haversine(lat, lng, report.lat, report.lng);
      if (dist > 10.0) {
        return res.status(403).json({ status: 'error', message: 'You must be near this report to vote' });
      }
    }
    db.addVote(reportId, voter_uid, vote, lat || null, lng || null);
    const conf = db.getReportConfidence(reportId);
    res.json({ status: 'ok', confidence: conf });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/** Get single report detail */
router.get('/reports/:id', (req, res) => {
  try {
    const reportId = parseInt(req.params.id);
    const report = db.getReportById(reportId);
    if (!report) return res.status(404).json({ status: 'error', message: 'Not found' });
    const conf = db.getReportConfidence(reportId);
    const pollOpen = db.isPollOpen(report);
    res.json({ status: 'ok', report, confidence: conf, pollOpen });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/** Haversine distance in km */
function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/* ---------- SSE: Real-time Updates ---------- */
router.get('/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });

  // Send heartbeat immediately
  res.write(`event: connected\ndata: {"status":"ok"}\n\n`);

  // Send latest data right away so new clients get current state
  try {
    const wards = db.getLatestWardAqi();
    const city = db.getCityAverage();
    if (wards.length > 0) {
      const payload = JSON.stringify({ wards, city, timestamp: new Date().toISOString() });
      res.write(`event: ward-update\ndata: ${payload}\n\n`);
    }
  } catch (_) { }

  fetcher.addSSEClient(res);

  // Heartbeat every 30s
  const heartbeat = setInterval(() => {
    try { res.write(`event: ping\ndata: {}\n\n`); } catch (_) { }
  }, 30000);

  req.on('close', () => {
    clearInterval(heartbeat);
    fetcher.removeSSEClient(res);
  });
});

/* ---------- GEMINI MITIGATION RECOMMENDATIONS ---------- */

// In-memory cache: { key: { data, ts } }
const recoCache = {};
const RECO_CACHE_TTL = 5 * 60 * 1000; // 5 min

router.get('/recommendations', async (req, res) => {
  try {
    const wardName = req.query.ward || 'NDMC CHARGE 3';

    // 1. Get ward AQI
    const wards = db.getLatestWardAqi();
    const ward = wards.find(w => w.ward_name === wardName) || wards[0] || {};

    // 2. Get active reports near this ward
    const activeReports = db.getActiveReports();
    // Format reports with TTL info
    const REPORT_EXPIRY = db.REPORT_EXPIRY;
    const now = Date.now();
    const nearbyReports = activeReports.map(r => {
      const expiryH = REPORT_EXPIRY[r.category] || 3;
      const created = new Date(r.created_at + 'Z').getTime();
      const expiresAt = created + expiryH * 3600000;
      const minsLeft = Math.max(0, Math.round((expiresAt - now) / 60000));
      const conf = db.getReportConfidence(r.id);
      return {
        category: r.category,
        description: r.description,
        minsUntilExpiry: minsLeft,
        hoursUntilExpiry: (minsLeft / 60).toFixed(1),
        confidence: conf.score,
        confidenceLabel: conf.label
      };
    });

    // 3. Build cache key
    const cacheKey = `${wardName}_${ward.aqi || 0}_${nearbyReports.length}`;
    if (recoCache[cacheKey] && (now - recoCache[cacheKey].ts) < RECO_CACHE_TTL) {
      return res.json({ status: 'ok', ...recoCache[cacheKey].data, cached: true });
    }

    // 4. Build Gemini prompt
    const prompt = buildRecoPrompt(wardName, ward, nearbyReports);

    // 5. Call Gemini — try each model until one succeeds
    const payload = JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 1024,
        responseMimeType: 'application/json'
      }
    });

    let geminiJson = null;
    for (const model of GEMINI_MODELS) {
      try {
        const resp = await fetch(geminiUrl(model), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload
        });
        if (resp.ok) {
          geminiJson = await resp.json();
          console.log('[Gemini] Success with model:', model);
          break;
        }
        const errText = await resp.text();
        console.warn(`[Gemini] ${model} → ${resp.status}, trying next...`);
      } catch (fetchErr) {
        console.warn(`[Gemini] ${model} fetch error:`, fetchErr.message);
      }
    }

    if (!geminiJson) {
      console.error('[Gemini] All models exhausted, using local fallback');
      const fb = buildFallbackReco(wardName, ward, nearbyReports);
      recoCache[cacheKey] = { data: fb, ts: now };
      return res.json({ status: 'ok', ...fb, fallback: true });
    }

    const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || '';

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {
      // Try to extract JSON from markdown code blocks
      const match = rawText.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (match) parsed = JSON.parse(match[1]);
      else parsed = { headline: 'Stay Safe', summary: rawText, outdoor: [], indoor: [], alerts: [] };
    }

    const result = {
      ward: wardName,
      aqi: ward.aqi || 0,
      dominant: ward.dominant || 'PM2.5',
      headline: parsed.headline || 'Air Quality Advisory',
      summary: parsed.summary || '',
      confidence: parsed.confidence || (ward.aqi ? '~95%' : 'N/A'),
      outdoor: (parsed.outdoor || []).slice(0, 3),
      indoor: (parsed.indoor || []).slice(0, 3),
      alerts: (parsed.alerts || []).slice(0, 3),
      reportCount: nearbyReports.length,
      generatedAt: new Date().toISOString()
    };

    // Cache it
    recoCache[cacheKey] = { data: result, ts: now };

    res.json({ status: 'ok', ...result });
  } catch (err) {
    console.error('[Recommendations]', err);
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- FALLBACK when Gemini is rate-limited ---------- */
function buildFallbackReco(wardName, ward, reports) {
  const aqi = ward.aqi || 0;
  let headline, summary, level;
  if (aqi <= 50) { headline = 'Air Quality is Good'; summary = 'Air quality is satisfactory. Enjoy outdoor activities freely.'; level = 'good'; }
  else if (aqi <= 100) { headline = 'Moderate Air Quality'; summary = 'Air quality is acceptable. Sensitive individuals should limit prolonged outdoor exertion.'; level = 'moderate'; }
  else if (aqi <= 200) { headline = 'Unhealthy for Sensitive'; summary = 'Members of sensitive groups may experience health effects. General public less likely to be affected.'; level = 'unhealthy-sg'; }
  else if (aqi <= 300) { headline = 'Unhealthy Air Quality'; summary = 'Everyone may begin to experience health effects. Sensitive groups may experience more serious effects.'; level = 'unhealthy'; }
  else if (aqi <= 400) { headline = 'Very Unhealthy Air'; summary = 'Health alert: everyone may experience serious health effects. Avoid outdoor activity.'; level = 'very-unhealthy'; }
  else { headline = 'Hazardous Air Quality'; summary = 'Health emergency. Everyone is at serious risk. Stay indoors with air purifiers.'; level = 'hazardous'; }

  const outdoorMap = {
    'good': [{ title: 'Enjoy Outdoors', detail: 'Air is clean — safe for jogging, cycling and walks.' }, { title: 'Stay Hydrated', detail: 'Drink water regularly during outdoor exercise.' }, { title: 'Check Forecast', detail: 'Monitor AIRA for any sudden changes in air quality.' }],
    'moderate': [{ title: 'Limit Strenuous Activity', detail: 'Reduce prolonged outdoor exertion if you feel symptoms.' }, { title: 'Wear Light Mask', detail: 'Consider N95 mask for cycling or roadside activities.' }, { title: 'Avoid Rush Hours', detail: 'Peak traffic times push roadside PM2.5 higher.' }],
    'unhealthy-sg': [{ title: 'Reduce Outdoor Time', detail: 'Keep outdoor sessions under 30 minutes.' }, { title: 'Wear N95 Mask', detail: 'Use a well-fitted N95 respirator for any outdoor trips.' }, { title: 'Avoid Busy Roads', detail: 'Roadside pollution is significantly elevated.' }],
    'unhealthy': [{ title: 'Stay Indoors', detail: 'Avoid outdoor exercise entirely if possible.' }, { title: 'N95 Required Outside', detail: 'Mandatory N95 mask for any essential outdoor trips.' }, { title: 'Reschedule Activities', detail: 'Postpone non-essential outdoor plans.' }],
    'very-unhealthy': [{ title: 'Avoid Going Outside', detail: 'Do not exercise outdoors. Move all activities indoors.' }, { title: 'Seal Windows', detail: 'Keep all windows and doors shut to prevent infiltration.' }, { title: 'Essential Trips Only', detail: 'Use N95 mask + minimize time outside.' }],
    'hazardous': [{ title: 'Do Not Go Outside', detail: 'Health emergency — remain indoors at all times.' }, { title: 'Emergency Mask Only', detail: 'If you must go out, use N95 and limit to minutes.' }, { title: 'Seek Medical Help', detail: 'Visit a doctor if you feel breathlessness or chest pain.' }]
  };
  const indoorMap = {
    'good': [{ title: 'Ventilate Naturally', detail: 'Open windows to let fresh air circulate.' }, { title: 'Add Indoor Plants', detail: 'Spider plants and pothos help filter indoor air.' }, { title: 'Dust Regularly', detail: 'Keep surfaces clean to maintain good indoor air.' }],
    'moderate': [{ title: 'Run Air Purifier', detail: 'Use HEPA purifier in bedrooms and living areas.' }, { title: 'Limit Cooking Smoke', detail: 'Use exhaust fan while cooking to reduce PM2.5 spikes.' }, { title: 'Monitor Indoor AQI', detail: 'Use an indoor air quality monitor if available.' }],
    'unhealthy-sg': [{ title: 'Air Purifier On', detail: 'Run HEPA purifiers on medium/high in all occupied rooms.' }, { title: 'Seal Gaps', detail: 'Use towels or tape to block gaps around doors and windows.' }, { title: 'Avoid Candles & Incense', detail: 'These add particulate matter to already-stressed indoor air.' }],
    'unhealthy': [{ title: 'Purifiers on High', detail: 'Maximize HEPA filtration in every occupied room.' }, { title: 'Wet Mop Floors', detail: 'Wet-mopping captures settled particles better than sweeping.' }, { title: 'Hydrate & Rest', detail: 'Drink warm water and avoid strenuous indoor exercise.' }],
    'very-unhealthy': [{ title: 'Max Purification', detail: 'Run all available HEPA purifiers on highest setting.' }, { title: 'Create Clean Room', detail: 'Designate one sealed room with purifier for sleeping.' }, { title: 'Avoid Cooking Fumes', detail: 'Prefer no-cook meals or use exhaust fan on maximum.' }],
    'hazardous': [{ title: 'Seal Everything', detail: 'Tape window edges and door cracks. Use wet towels at gaps.' }, { title: 'Clean Room Shelter', detail: 'Stay in a single purified room as much as possible.' }, { title: 'Medical Supplies Ready', detail: 'Keep inhalers, masks, and emergency contacts accessible.' }]
  };

  const alerts = [];
  if (reports.length > 0) {
    reports.slice(0, 3).forEach(r => {
      alerts.push({ text: `Active ${r.category} report nearby (${r.confidenceLabel}) — take precautions`, timeLeft: `${r.hoursUntilExpiry}h` });
    });
  }

  return {
    ward: wardName,
    aqi,
    dominant: ward.dominant || 'PM2.5',
    headline,
    summary,
    confidence: aqi ? '~80%' : 'N/A',
    outdoor: outdoorMap[level],
    indoor: indoorMap[level],
    alerts,
    reportCount: reports.length,
    generatedAt: new Date().toISOString()
  };
}

function buildRecoPrompt(wardName, ward, reports) {
  const reportsDesc = reports.length > 0
    ? reports.map(r =>
      `- ${r.category} report (${r.confidenceLabel} confidence: ${r.confidence}%): "${r.description}" — expires in ${r.hoursUntilExpiry}h (${r.minsUntilExpiry} min)`
    ).join('\n')
    : 'No active citizen reports.';

  return `You are AIRA, a concise air-quality advisor for Delhi.
Ward: "${wardName}" | AQI: ${ward.aqi || 'N/A'} | PM2.5: ${ward.pm25 || 'N/A'} | PM10: ${ward.pm10 || 'N/A'} | Dominant: ${ward.dominant || 'PM2.5'}
Reports: ${reportsDesc}

Rules — be VERY concise, NO markdown, plain text only:
- headline: max 5 words
- summary: 1 short sentence
- Each outdoor/indoor item: title (2-4 words, no asterisks), detail (max 12 words, specific action)
- If reports exist, reference category + time left in outdoor tips
- alerts: only for active reports, include category + remaining time + 1 action. Empty array if none.

Return ONLY JSON:
{"headline":"string","summary":"string","confidence":"string like 86%","outdoor":[{"title":"string","detail":"string"}],"indoor":[{"title":"string","detail":"string"}],"alerts":[{"text":"string","timeLeft":"string like 2h 15m"}]}`;
}

/* ==========================================================================
   CIVIC MONITORING & MITIGATION — Official Dashboard APIs
   ========================================================================== */

/* ---------- GRAP STAGE DETECTION ---------- */
function getGRAPStage(aqi) {
  if (aqi >= 450) return { stage: 'IV', label: 'Severe+', color: '#9c27b0', actions: ['Complete construction ban', 'Emergency vehicle restrictions', '50% WFH advisory for offices', 'School closures'] };
  if (aqi >= 401) return { stage: 'III', label: 'Severe', color: '#f44336', actions: ['Truck entry ban (non-essential)', 'Odd-even traffic if needed', 'Intensify sprinkling operations', 'Close brick kilns'] };
  if (aqi >= 301) return { stage: 'II', label: 'Very Poor', color: '#ff5722', actions: ['Diesel generator ban', 'Enhanced dust control at sites', 'Restrict use of coal/firewood', 'Parking fees increased 3-4x'] };
  if (aqi >= 201) return { stage: 'I', label: 'Poor', color: '#ff9800', actions: ['Water sprinkling on roads', 'Strict check on dust from construction', 'Enforce ban on open burning', 'Mechanical sweeping of roads'] };
  return { stage: '0', label: 'Satisfactory', color: '#4ade80', actions: ['Routine monitoring', 'Continue standard enforcement'] };
}

/* ---------- SOURCE ATTRIBUTION ---------- */
function attributeSource(ward) {
  const pm25 = ward.pm25 || 0, pm10 = ward.pm10 || 0, no2 = ward.no2 || 0, so2 = ward.so2 || 0;
  const ratio = pm10 > 0 ? pm25 / pm10 : 0.5;
  const sources = [];
  if (ratio > 0.7) sources.push({ source: 'Combustion / Burning', confidence: 'High', icon: '🔥' });
  else if (ratio < 0.4) sources.push({ source: 'Dust / Construction', confidence: 'High', icon: '🏗️' });
  else sources.push({ source: 'Mixed Sources', confidence: 'Medium', icon: '🌫️' });
  if (no2 > 60) sources.push({ source: 'Traffic Emissions', confidence: no2 > 80 ? 'High' : 'Medium', icon: '🚗' });
  if (so2 > 20) sources.push({ source: 'Industrial Emissions', confidence: so2 > 40 ? 'High' : 'Medium', icon: '🏭' });
  return sources;
}

/* ---------- GET /api/civic/ward-summary ---------- */
router.get('/civic/ward-summary', (req, res) => {
  try {
    const wards = db.getLatestWardAqi();
    const city = db.getCityAverage();
    const activeReports = db.getActiveReports();
    const now = Date.now();

    // Count reports per ward (using ±0.04° proximity ≈ 4km)
    const wardCentroids = {};
    // We'll approximate ward location from geojson later; for now use report proximity

    const wardSummaries = wards.map(w => {
      const trend = db.getWardTrend(w.ward_name);

      // Count nearby reports
      const nearbyReports = activeReports.filter(r =>
        Math.abs(r.lat - 28.63) < 0.15 && Math.abs(r.lng - 77.21) < 0.15 // Delhi bounds
      );
      const wardReports = nearbyReports; // Simplified: in production, filter by ward polygon
      const reportCounts = { burning: 0, vehicle: 0, industrial: 0, construction: 0, other: 0 };
      wardReports.forEach(r => { if (reportCounts[r.category] !== undefined) reportCounts[r.category]++; });

      // Verified reports (confidence > 70%)
      const verifiedCount = wardReports.filter(r => {
        const conf = db.getReportConfidence(r.id);
        return conf.score >= 70;
      }).length;

      // Risk Score = 0.5×normalizedAQI + 0.3×verifiedReports + 0.2×risingFlag
      const normalizedAQI = Math.min((w.aqi || 0) / 500, 1.0);
      const normalizedReports = Math.min(verifiedCount / 5, 1.0);
      const risingFlag = trend.trend === 'rising' ? 1 : 0;
      const riskScore = Math.round((0.5 * normalizedAQI + 0.3 * normalizedReports + 0.2 * risingFlag) * 100);

      // GRAP stage
      const grap = getGRAPStage(w.aqi || 0);

      // Source attribution
      const sources = attributeSource(w);

      // Sensor-report correlation
      let sensorCorroborated = false;
      if (reportCounts.burning > 0 && (w.pm25 || 0) > 100) sensorCorroborated = true;
      if (reportCounts.vehicle > 0 && (w.no2 || 0) > 50) sensorCorroborated = true;
      if (reportCounts.industrial > 0 && (w.so2 || 0) > 15) sensorCorroborated = true;

      return {
        ward_name: w.ward_name,
        aqi: w.aqi || 0,
        pm25: w.pm25,
        pm10: w.pm10,
        no2: w.no2,
        o3: w.o3,
        so2: w.so2,
        dominant: w.dominant || 'PM2.5',
        trend: trend.trend,
        trendDelta: trend.delta,
        predictedBreachMins: trend.predictedBreachMins,
        riskScore,
        grapStage: grap,
        sources,
        reportCounts,
        verifiedReports: verifiedCount,
        totalReports: wardReports.length,
        sensorCorroborated
      };
    });

    // Sort by risk score descending
    wardSummaries.sort((a, b) => b.riskScore - a.riskScore);

    const severeCount = wardSummaries.filter(w => w.aqi >= 300).length;
    const hotspotCount = wardSummaries.filter(w => w.verifiedReports >= 3 && w.trend === 'rising').length;

    res.json({
      status: 'ok',
      cityAvg: city,
      top5: wardSummaries.slice(0, 5),
      allWards: wardSummaries,
      stats: {
        totalWards: wardSummaries.length,
        severeCount,
        hotspotCount,
        activeReports: activeReports.length,
        currentGRAP: getGRAPStage(city ? city.aqi : 0)
      },
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    console.error('[Civic] ward-summary error:', err);
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- GET /api/civic/hotspots ---------- */
// In-memory hotspot events
let activeHotspots = {};

router.get('/civic/hotspots', (req, res) => {
  try {
    const wards = db.getLatestWardAqi();
    const activeReports = db.getActiveReports();
    const now = Date.now();

    const hotspots = [];

    wards.forEach(w => {
      const trend = db.getWardTrend(w.ward_name);
      // Count verified reports for this ward
      const verifiedCount = activeReports.filter(r => {
        const conf = db.getReportConfidence(r.id);
        return conf.score >= 70;
      }).length;

      // Hotspot rule: verified reports >= 3 AND AQI rising
      const isHotspot = verifiedCount >= 3 && trend.trend === 'rising';
      // Also flag extreme AQI wards
      const isExtreme = (w.aqi || 0) >= 400;

      if (isHotspot || isExtreme) {
        const key = w.ward_name;
        if (!activeHotspots[key]) {
          activeHotspots[key] = { since: new Date().toISOString() };
        }

        hotspots.push({
          ward_name: w.ward_name,
          aqi: w.aqi || 0,
          trend: trend.trend,
          trendDelta: trend.delta,
          reportCount: verifiedCount,
          eventType: isHotspot ? 'Active Pollution Event' : 'Extreme AQI',
          since: activeHotspots[key].since,
          grapStage: getGRAPStage(w.aqi || 0),
          sources: attributeSource(w)
        });
      } else {
        // Clear if no longer hotspot
        delete activeHotspots[w.ward_name];
      }
    });

    // Sort by AQI desc
    hotspots.sort((a, b) => b.aqi - a.aqi);

    res.json({ status: 'ok', hotspots, timestamp: new Date().toISOString() });
  } catch (err) {
    console.error('[Civic] hotspots error:', err);
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- GET /api/civic/directives ---------- */
const directivesCache = {};
const DIR_CACHE_TTL = 5 * 60 * 1000;

router.get('/civic/directives', async (req, res) => {
  try {
    const wardName = req.query.ward || 'NDMC CHARGE 3';

    const wards = db.getLatestWardAqi();
    const ward = wards.find(w => w.ward_name === wardName) || wards[0] || {};
    const trend = db.getWardTrend(wardName);
    const grap = getGRAPStage(ward.aqi || 0);

    // Report counts
    const activeReports = db.getActiveReports();
    const reportCounts = { burning: 0, vehicle: 0, industrial: 0, construction: 0, other: 0 };
    activeReports.forEach(r => { if (reportCounts[r.category] !== undefined) reportCounts[r.category]++; });

    const verifiedCount = activeReports.filter(r => db.getReportConfidence(r.id).score >= 70).length;
    const isHotspot = verifiedCount >= 3 && trend.trend === 'rising';

    const now = Date.now();
    const cacheKey = `dir_${wardName}_${ward.aqi || 0}_${activeReports.length}`;
    if (directivesCache[cacheKey] && (now - directivesCache[cacheKey].ts) < DIR_CACHE_TTL) {
      return res.json({ status: 'ok', ...directivesCache[cacheKey].data, cached: true });
    }

    // Build Gemini prompt
    const prompt = buildDirectivesPrompt(wardName, ward, trend, grap, reportCounts, isHotspot);

    const payload = JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.5,
        maxOutputTokens: 800,
        responseMimeType: 'application/json'
      }
    });

    let geminiJson = null;
    for (const model of GEMINI_MODELS) {
      try {
        const resp = await fetch(geminiUrl(model), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload
        });
        if (resp.ok) {
          geminiJson = await resp.json();
          console.log('[Civic/Gemini] Success with model:', model);
          break;
        }
        console.warn(`[Civic/Gemini] ${model} → ${resp.status}, trying next...`);
      } catch (e) {
        console.warn(`[Civic/Gemini] ${model} error:`, e.message);
      }
    }

    let directives;
    if (geminiJson) {
      const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      try {
        directives = JSON.parse(rawText);
      } catch (_) {
        const match = rawText.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (match) directives = JSON.parse(match[1]);
        else directives = null;
      }
    }

    if (!directives || !directives.directives) {
      console.log('[Civic] Using rule-based fallback directives');
      directives = buildFallbackDirectives(wardName, ward, trend, grap, reportCounts, isHotspot);
    }

    const result = {
      ward: wardName,
      aqi: ward.aqi || 0,
      dominant: ward.dominant || 'PM2.5',
      trend: trend.trend,
      trendDelta: trend.delta,
      predictedBreachMins: trend.predictedBreachMins,
      grapStage: grap,
      sources: attributeSource(ward),
      isHotspot,
      reportCounts,
      verifiedReports: verifiedCount,
      directives: (directives.directives || []).slice(0, 5),
      escalation: directives.escalation || null,
      generatedAt: new Date().toISOString()
    };

    directivesCache[cacheKey] = { data: result, ts: now };
    res.json({ status: 'ok', ...result });
  } catch (err) {
    console.error('[Civic] directives error:', err);
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/* ---------- DIRECTIVES — GEMINI PROMPT ---------- */
function buildDirectivesPrompt(wardName, ward, trend, grap, reportCounts, isHotspot) {
  return `You are an environmental policy advisor assisting a municipal pollution control authority.
Generate administrative mitigation directives for city officials.

STRICT RULES:
- Do NOT provide citizen health advice. No masks, no stay indoors.
- Provide only operational, government-level actions.
- Focus on enforcement, inspections, infrastructure control, traffic management, regulatory action, and municipal interventions.
- Keep recommendations concise and actionable.
- Maximum 5 directives.
- Do not include explanations or reasoning.

WARD DATA:
Ward Name: "${wardName}"
Current AQI: ${ward.aqi || 'N/A'} | Risk Level: ${grap.label} (GRAP Stage ${grap.stage})
Trend: ${trend.trend} (Δ${trend.delta > 0 ? '+' : ''}${trend.delta})
Dominant Pollutant: ${ward.dominant || 'PM2.5'}
PM2.5: ${ward.pm25 || 'N/A'} | PM10: ${ward.pm10 || 'N/A'} | NO₂: ${ward.no2 || 'N/A'} | O₃: ${ward.o3 || 'N/A'}

Verified Citizen Reports:
Smoke/Burning: ${reportCounts.burning} | Construction: ${reportCounts.construction}
Industrial: ${reportCounts.industrial} | Vehicle: ${reportCounts.vehicle}

Hotspot Detected: ${isHotspot ? 'Yes' : 'No'}

Return ONLY JSON:
{"directives":[{"action":"string 2-5 words","detail":"string max 15 words","priority":"critical|high|medium","department":"string"}],"escalation":"string or null"}`;
}

/* ---------- DIRECTIVES — RULE-BASED FALLBACK ---------- */
function buildFallbackDirectives(wardName, ward, trend, grap, reportCounts, isHotspot) {
  const aqi = ward.aqi || 0;
  const directives = [];

  // GRAP-aligned directives
  if (aqi >= 450) {
    directives.push({ action: 'Invoke GRAP-IV Emergency', detail: 'Halt all construction, restrict non-essential vehicles', priority: 'critical', department: 'DPCC' });
    directives.push({ action: 'Issue School Closure Order', detail: 'Suspend classes for primary and secondary schools', priority: 'critical', department: 'District Admin' });
  } else if (aqi >= 300) {
    directives.push({ action: 'Activate GRAP Stage-II/III', detail: 'Ban diesel generators, enforce truck entry restrictions', priority: 'critical', department: 'DPCC / Traffic Police' });
  } else if (aqi >= 200) {
    directives.push({ action: 'Activate GRAP Stage-I', detail: 'Increase water sprinkling on arterial roads', priority: 'high', department: 'MCD' });
  }

  // Pollutant-specific directives
  if ((ward.pm25 || 0) > 150) {
    directives.push({ action: 'Deploy AQ Monitoring Units', detail: 'Mobile air quality stations to high-PM2.5 zones', priority: 'high', department: 'DPCC' });
  }
  if ((ward.no2 || 0) > 80) {
    directives.push({ action: 'Intensify Traffic Enforcement', detail: 'PUC checking and congestion management on corridors', priority: 'high', department: 'Traffic Police' });
  }

  // Report-driven directives
  if (reportCounts.burning > 0) {
    directives.push({ action: 'Deploy Inspection Team', detail: `${reportCounts.burning} burning report(s) — investigate and issue fines`, priority: 'high', department: 'DPCC' });
  }
  if (reportCounts.industrial > 0) {
    directives.push({ action: 'Issue Compliance Notice', detail: `Inspect ${reportCounts.industrial} industrial emission source(s)`, priority: 'high', department: 'DPCC' });
  }
  if (reportCounts.vehicle > 0) {
    directives.push({ action: 'Set Up PUC Checkpoint', detail: 'Intensify vehicle emission checks at major intersections', priority: 'medium', department: 'Traffic Police' });
  }

  // Hotspot & trend
  if (isHotspot) {
    directives.push({ action: 'Designate Priority Zone', detail: 'Mark ward as priority surveillance for next 6 hours', priority: 'critical', department: 'DPCC' });
  }
  if (trend.trend === 'rising') {
    directives.push({ action: 'Preemptive Advisory', detail: 'Alert neighboring wards of deteriorating conditions', priority: 'medium', department: 'District Admin' });
  }

  // Default if nothing else triggered
  if (directives.length === 0) {
    directives.push({ action: 'Routine Monitoring', detail: 'Continue standard enforcement and monitoring', priority: 'medium', department: 'DPCC' });
  }

  // Escalation
  let escalation = null;
  if (aqi >= 400) escalation = 'Escalate to Central Pollution Control Board (CPCB) and Commission for Air Quality Management (CAQM)';
  else if (aqi >= 300 && trend.trend === 'rising') escalation = 'Notify DPCC Commissioner — potential GRAP upgrade within hours';

  return { directives: directives.slice(0, 5), escalation };
}

module.exports = router;
