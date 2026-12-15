import { useState, useRef, useEffect } from "react";
import { supabase } from "./lib/supabaseClient";
import { Capacitor } from "@capacitor/core";
import { getAuthRedirectUrl, handleSupabaseAuthDeepLink, isPasswordRecoveryUrl } from "./lib/authRedirect";
import { getListingShareUrl, parseListingIdFromUrl, tryOpenListingInApp } from "./lib/shareLinks";
import { fetchAppDatabaseShape, userFromRow } from "./lib/databaseToAppState";
import {
  createListing,
  updateListing,
  deleteListing,
} from "./lib/listingsApi";
import {
  insertTradeProposal,
  updateTradeProposal,
  executeTradeProposal,
} from "./lib/tradeProposalsApi";
import {
  formatListingSaveError,
  resolveListingPhotosForSave,
} from "./lib/listingPhotos";
import {
  upsertTransaction,
  updateTransaction,
  upsertShipment,
  updateShipmentById,
  updateShipmentByTxnId,
  insertConversation,
  insertChatMessage,
  updateConversationFlags,
  insertDispute,
  updateDisputeById,
  insertRating,
  tryReleaseEscrow,
  insertNotification,
  markNotificationRead,
  markAllNotificationsRead,
} from "./lib/marketplaceApi";
import { createShippingLabel } from "./lib/shippoLabel";
import {
  openConnectOnboardingInApp,
  setPayoutPreference,
  startStripeConnectOnboarding,
  transferSellerPayout,
} from "./lib/stripeConnect";
import PaymentSheetModal from "./PaymentSheetModal";
import SetupPaymentModal from "./SetupPaymentModal";
import InstantPayoutCardModal from "./InstantPayoutCardModal";
import { hasUsablePaymentMethod, hasStripeConnect, syncPaymentMethods } from "./lib/stripeCustomer";
import ShipTab from "./ShipTab";
import { fetchEbayMarketValue, getCachedMarketValue } from "./lib/ebayMarketValue";
import {
  DEFAULT_USPS_RATES,
  fetchShippingRates,
  getCachedShippingRates,
  getInsuranceCost,
  getShippingRate,
  saveShippingRates,
} from "./lib/shippingRates";
import { ensureUserProfile, profileFromAuthUser, resolveAuthBootstrap } from "./lib/authSession";
import { updateOwnUser } from "./lib/usersApi";
import {
  BellIcon,
  figureInitials,
  stripToastEmoji,
  UI_FONT,
  UserAvatar,
  VerifiedInHandBadge,
  getListingVideoEmbed,
} from "./lib/mobileUi";

const LOGO_IMG = (process.env.PUBLIC_URL || "") + "/in-hand-logo.png";
// ─── CONSTANTS ────────────────────────────────────────────────────────────────
const LINE_COLOR = {
  "G.I. Joe":            { from: "#ff6b6b", to: "#ee5a24", light: "#fff0f0" },
  "Transformers":        { from: "#3A7BD5", to: "#5B8DD9", light: "#f0f0ff" },
  "Masters of Universe": { from: "#f9ca24", to: "#f0932b", light: "#fffbf0" },
  "Star Wars":           { from: "#6c5ce7", to: "#a29bfe", light: "#f5f0ff" },
  "TMNT":                { from: "#00b894", to: "#55efc4", light: "#f0fff8" },
};
const lc = (line) => LINE_COLOR[line] || { from: "#636e72", to: "#b2bec3", light: "#f7f7f7" };
// ─── BRAND CATALOGUE ─────────────────────────────────────────────────────────
const BRANDS = [
  { name:"Hasbro",    lines:["G.I. Joe","Transformers","Marvel Legends","Power Rangers","Star Wars (Hasbro)"] },
  { name:"Kenner",    lines:["Star Wars (Vintage)","Batman","Aliens","Terminator","Super Powers"] },
  { name:"Mattel",    lines:["Masters of Universe","WWE","Hot Wheels","DC Universe"] },
  { name:"Playmates", lines:["TMNT","Star Trek","Simpsons"] },
  { name:"NECA",      lines:["Predator","Alien","TMNT (NECA)","IT","Terminator (NECA)"] },
  { name:"McFarlane", lines:["DC Multiverse","Halo","Mortal Kombat","NFL","NBA"] },
  { name:"Bandai",    lines:["Dragon Ball","Gundam","Power Rangers (Bandai)","S.H.Figuarts"] },
  { name:"Funko",     lines:["POP!","Funko Gold","Bitty POP!"] },
  { name:"Mezco",     lines:["One:12 Collective","Toony Terrors","Mega-Scale"] },
  { name:"Super7",    lines:["ReAction","Ultimate","MOTU (Super7)","Ultimates!"] },
  { name:"Hot Toys",  lines:["Marvel (Hot Toys)","DC (Hot Toys)","Star Wars (Hot Toys)","Movie Masterpiece"] },
  { name:"Sideshow",  lines:["Premium Format","Comiquette","Sixth Scale"] },
  { name:"Custom",    lines:["Custom Build","Repaint","Kitbash","Scratch Built","3D Printed"] },
  { name:"Other",     lines:["Independent","Unknown"] },
];

const ALL_LINES = ["All", ...BRANDS.flatMap(b => b.lines)];
const ALL_BRANDS = ["All", ...BRANDS.map(b => b.name)];
const getLinesForBrand = (brand) => brand === "All" ? ALL_LINES : (BRANDS.find(b=>b.name===brand)?.lines || ALL_LINES.slice(1));

const AVATARS = ["🦖","🤖","🎖️","🏰","🌌","🐢","💀","⚙️","🥷","🚀","🍕","🎯","🐍","📻","🟠","⚔️","🌑","🔫"];
const FIGURE_EMOJIS = ["🥷","🤖","⚔️","🌑","🐢","💀","🔫","🤍","⚡","🍕","🎯","🐍","📻","🟠","🦸","🧙","👾","🛡️","🗡️","🔱"];
const PLATFORM_FEE = 0.05;      // 5% on sales
const TRADE_FEE    = 2.00;      // $2 flat per party per trade

// ─── CONDITION HELPERS ────────────────────────────────────────────────────────
const condLabel = (isNew) => (isNew ? "Brand New" : "Used");
const condColor = (isNew) => isNew ? "#3A7BD5" : "#888";
const condBg    = (isNew) => isNew ? "#f0f0ff" : "#EEF2F7";

// ─── MARKET VALUE (offline seed + live eBay Browse API) ───────────────────────
// Live values come from Edge Function `ebay-market-value` (active listings by condition).
// MARKET_DATA remains a fallback for demos / when eBay is unreachable.
const MARKET_DATA = {
  "Snake Eyes (1982 O-Ring)":  { new:{ avg:520,  low:400,  high:680,  sales:6  }, used:{ avg:235, low:180, high:310, sales:14 }, trend:"up",   lastSold:"2024-11-09", history:[180,200,195,220,240,235,310,225,240,235,240,250,235,235] },
  "Optimus Prime G1 Boxed":    { new:{ avg:1300, low:980,  high:1700, sales:4  }, used:{ avg:550, low:420, high:720, sales:8  }, trend:"up",   lastSold:"2024-11-10", history:[420,450,500,480,530,560,550,600,580,550,570,720,610,550] },
  "He-Man MOTU (1982)":        { new:{ avg:210,  low:150,  high:290,  sales:5  }, used:{ avg:88,  low:60,  high:120, sales:22 }, trend:"flat", lastSold:"2024-11-07", history:[75,80,85,90,88,92,88,85,90,88,85,88,90,88] },
  "Darth Vader (12-back)":     { new:{ avg:2600, low:2000, high:3400, sales:3  }, used:{ avg:1100,low:900, high:1400,sales:5  }, trend:"up",   lastSold:"2024-11-05", history:[900,950,1000,1050,1100,1150,1200,1100,1050,1100,1150,1200,1100,1100] },
  "Leonardo '88":              { new:{ avg:680,  low:500,  high:900,  sales:5  }, used:{ avg:290, low:220, high:380, sales:11 }, trend:"up",   lastSold:"2024-11-11", history:[220,240,260,270,280,290,300,310,290,300,310,320,290,290] },
  "Skeletor Battle Armor":     { new:{ avg:340,  low:250,  high:460,  sales:4  }, used:{ avg:155, low:110, high:210, sales:9  }, trend:"flat", lastSold:"2024-11-08", history:[120,130,140,150,160,155,165,155,150,155,160,155,155,155] },
  "Megatron G1 Complete":      { new:{ avg:900,  low:700,  high:1150, sales:3  }, used:{ avg:400, low:320, high:500, sales:7  }, trend:"down", lastSold:"2024-11-06", history:[500,480,460,440,430,420,410,415,400,405,400,395,405,400] },
  "Storm Shadow (1984)":       { new:{ avg:390,  low:300,  high:520,  sales:7  }, used:{ avg:170, low:130, high:230, sales:16 }, trend:"up",   lastSold:"2024-11-12", history:[130,140,150,155,160,165,170,175,165,170,175,180,170,170] },
  "Luke Skywalker Bespin":     { new:{ avg:200,  low:145,  high:280,  sales:8  }, used:{ avg:90,  low:65,  high:130, sales:19 }, trend:"flat", lastSold:"2024-11-04", history:[75,80,85,88,90,92,90,88,90,92,90,88,90,90] },
  "Raphael Red Variant":       { new:{ avg:620,  low:480,  high:810,  sales:3  }, used:{ avg:280, low:210, high:360, sales:6  }, trend:"up",   lastSold:"2024-11-10", history:[210,230,250,265,270,280,290,280,285,280,290,300,280,280] },
  "Cobra Commander (Hood)":    { new:{ avg:390,  low:300,  high:520,  sales:5  }, used:{ avg:175, low:130, high:240, sales:12 }, trend:"up",   lastSold:"2024-11-08", history:[140,148,155,160,165,170,175,180,170,175,180,185,175,175] },
  "Soundwave G1 Complete":     { new:{ avg:1150, low:880,  high:1450, sales:4  }, used:{ avg:510, low:400, high:640, sales:9  }, trend:"up",   lastSold:"2024-11-09", history:[400,420,450,470,490,500,510,520,505,510,520,530,510,510] },
  "Boba Fett (Vintage)":       { new:{ avg:820,  low:640,  high:1050, sales:5  }, used:{ avg:360, low:280, high:460, sales:10 }, trend:"flat", lastSold:"2024-11-02", history:[300,310,330,340,350,360,355,360,365,355,360,365,360,360] },
  "Michelangelo '88":          { new:{ avg:620,  low:470,  high:800,  sales:6  }, used:{ avg:270, low:200, high:350, sales:13 }, trend:"up",   lastSold:"2024-11-11", history:[200,215,230,245,255,265,270,275,265,270,278,280,270,270] },
};

function getMarketValue(name) {
  return getCachedMarketValue(name) || MARKET_DATA[name] || null;
}

// Compare listing price against the correct tier (new or used)
function getPriceBadge(listingPrice, mv, isNew) {
  if (!mv) return null;
  const tier = isNew ? mv.new : mv.used;
  if (!tier) return null;
  const pct = ((listingPrice - tier.avg) / tier.avg) * 100;
  if (pct <= -15) return { label:"Great deal", color:"#1f7a5c", bg:"#edf7f2", short:"Great deal" };
  if (pct <= -5)  return { label:"Fair price", color:"#1f7a5c", bg:"#edf7f2", short:"Fair" };
  if (pct <= 10)  return { label:"At market", color:"#9a6700", bg:"#fbf4df", short:"At market" };
  if (pct <= 25)  return { label:"Above market", color:"#b42318", bg:"#fdeeed", short:"Above market" };
  return { label:"Overpriced", color:"#b42318", bg:"#fdeeed", short:"Overpriced" };
}

// ─── MARKET BADGE ─────────────────────────────────────────────────────────────
function MarketBadge({ name, value, isNew, mini }) {
  const mv = getMarketValue(name);
  if (!mv) return null;
  const badge = getPriceBadge(value, mv, isNew);
  if (!badge) return null;
  const tier = isNew ? mv.new : mv.used;
  if (mini) return (
    <span style={{ fontSize:9, background:badge.bg, color:badge.color, borderRadius:6, padding:"2px 7px", fontWeight:800 }}>{badge.short}</span>
  );
  return (
    <div style={{ display:"flex", alignItems:"center", gap:6, background:badge.bg, borderRadius:8, padding:"4px 10px", border:`1px solid ${badge.color}22` }}>
      <span style={{ fontSize:11, fontWeight:800, color:badge.color }}>{badge.label}</span>
      <span style={{ fontSize:10, color:"#aaa" }}>Mkt avg ${tier.avg}</span>
    </div>
  );
}

// ─── MARKET VALUE MODAL ───────────────────────────────────────────────────────
function MarketValueModal({ card, onClose }) {
  const [mv, setMv] = useState(() => getMarketValue(card.name));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [live, setLive] = useState(() => !!getCachedMarketValue(card.name));
  const isNew = card.isNew;
  const { from } = lc(card.line);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchEbayMarketValue(card.name);
        if (cancelled) return;
        if (data) {
          setMv(data);
          setLive(true);
        } else if (!getMarketValue(card.name)) {
          setMv(null);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e?.message || "Could not load eBay data");
          setMv(getMarketValue(card.name));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [card.name]);

  if (loading && !mv) return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"28px 20px 40px",width:"100%",maxWidth:430,textAlign:"center" }}>
        <div style={{ fontWeight:800,fontSize:16,color:"#2C3E50",marginBottom:8 }}>Loading</div>
        <div style={{ fontSize:12,color:"#aaa",marginBottom:20 }}>Fetching live market prices for this figure.</div>
        <Btn onClick={onClose} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Close</Btn>
      </div>
    </div>
  );

  if (!mv) return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"28px 20px 40px",width:"100%",maxWidth:430,textAlign:"center" }}>
        <div style={{ fontSize:40,marginBottom:12 }}>📡</div>
        <div style={{ fontWeight:800,fontSize:16,color:"#2C3E50",marginBottom:8 }}>No Market Data Yet</div>
        <div style={{ fontSize:12,color:"#aaa",marginBottom:20 }}>
          {error || "No matching eBay listings were found for this figure name."}
        </div>
        <Btn onClick={onClose} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Got it</Btn>
      </div>
    </div>
  );

  const badge = getPriceBadge(card.value, mv, isNew);
  const activeTier = (isNew ? mv.new : mv.used) || mv.new || mv.used;
  const history = mv.history?.length ? mv.history : [activeTier?.low, activeTier?.avg, activeTier?.high].filter(Boolean);
  const maxH = Math.max(...history), minH = Math.min(...history), range = maxH - minH || 1;
  const points = history.length > 1
    ? history.map((v,i) => `${(i/(history.length-1))*260},${40 - ((v-minH)/range)*36}`).join(" ")
    : `0,20 260,20`;
  const trend = mv.trend || "flat";
  const trendColor = trend==="up"?"#00b894":trend==="down"?"#ff6b6b":"#f0932b";
  const trendIcon  = trend==="up"?"↑":trend==="down"?"↓":"→";
  const sourceLine = live
    ? "Based on recent eBay prices"
    : "Estimated market data";

  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 44px",width:"100%",maxWidth:430,maxHeight:"85vh",overflowY:"auto" }}>
        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:18 }}>
          <div>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>📊 Market Value</div>
            <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>
              {loading ? "Loading…" : sourceLine}
            </div>
          </div>
          <button onClick={onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
        </div>

        {/* Figure + condition */}
        <div style={{ background:"#f9f9f9",borderRadius:16,padding:"12px 14px",marginBottom:16,display:"flex",gap:12,alignItems:"center" }}>
          <FigureImage card={card} size={56} borderRadius={12} />
          <div>
            <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50" }}>{card.name}</div>
            <div style={{ display:"flex",gap:6,marginTop:4,alignItems:"center",flexWrap:"wrap" }}>
              <span style={{ fontSize:10,fontWeight:800,background:condBg(isNew),color:condColor(isNew),borderRadius:6,padding:"2px 8px" }}>{condLabel(isNew)}</span>
              <span style={{ fontWeight:800,fontSize:13,color:from }}>Listed: ${card.value}</span>
              {badge && <span style={{ fontSize:10,background:badge.bg,color:badge.color,borderRadius:6,padding:"2px 8px",fontWeight:800 }}>{badge.short}</span>}
            </div>
          </div>
        </div>

        {/* Two-tier pricing cards */}
        <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:16 }}>
          {[
            { key:"new", label:"📦 Brand New", tier:mv.new, active:isNew },
            { key:"used",label:"🔓 Used",       tier:mv.used, active:!isNew },
          ].map(({ key, label, tier, active }) => (
            <div key={key} style={{ background:active?"#2C3E50":"#f9f9f9", borderRadius:16, padding:"14px 12px", border:`2px solid ${active?"#2C3E50":"transparent"}` }}>
              <div style={{ fontSize:11,fontWeight:700,color:active?"rgba(255,255,255,0.6)":"#aaa",marginBottom:6 }}>{label}</div>
              {tier ? (
                <>
                  <div style={{ fontWeight:900,fontSize:22,color:active?"#fff":from,marginBottom:2 }}>${tier.avg}</div>
                  <div style={{ fontSize:10,color:active?"rgba(255,255,255,0.4)":"#ccc" }}>avg · ${tier.low}–${tier.high}</div>
                  <div style={{ fontSize:10,color:active?"rgba(255,255,255,0.4)":"#ccc",marginTop:2 }}>{tier.sales} listings</div>
                </>
              ) : (
                <div style={{ fontSize:12,color:active?"rgba(255,255,255,0.5)":"#ccc",marginTop:8 }}>No data</div>
              )}
              {active && tier && <div style={{ fontSize:9,background:"rgba(255,255,255,0.15)",color:"#fff",borderRadius:5,padding:"2px 7px",marginTop:6,display:"inline-block",fontWeight:700 }}>THIS LISTING</div>}
            </div>
          ))}
        </div>

        {/* Price position bar */}
        {activeTier && (
          <div style={{ background:"#f9f9f9",borderRadius:14,padding:"14px",marginBottom:16 }}>
            <div style={{ display:"flex",justifyContent:"space-between",marginBottom:8 }}>
              <span style={{ fontSize:12,fontWeight:700,color:"#555" }}>Price Position</span>
              <span style={{ fontSize:12,fontWeight:800,color:badge?.color }}>{badge?.label}</span>
            </div>
            <div style={{ position:"relative",height:8,background:"linear-gradient(90deg,#00b894,#f9ca24,#ff6b6b)",borderRadius:6,marginBottom:6 }}>
              {(() => {
                const spread = (activeTier.high - activeTier.low) || 1;
                const pct = Math.min(Math.max(((card.value - activeTier.low) / spread) * 100, 2), 98);
                return <div style={{ position:"absolute",top:-4,left:`${pct}%`,transform:"translateX(-50%)",width:16,height:16,borderRadius:"50%",background:"#2C3E50",border:"3px solid #fff",boxShadow:"0 2px 6px rgba(0,0,0,0.2)" }} />;
              })()}
            </div>
            <div style={{ display:"flex",justifyContent:"space-between",fontSize:10,color:"#aaa" }}>
              <span>Low ${activeTier.low}</span><span>High ${activeTier.high}</span>
            </div>
          </div>
        )}

        {/* Sparkline */}
        {history.length > 1 && (
          <div style={{ background:"#f9f9f9",borderRadius:14,padding:"14px",marginBottom:16 }}>
            <div style={{ display:"flex",justifyContent:"space-between",marginBottom:10,alignItems:"center" }}>
              <span style={{ fontSize:12,fontWeight:700,color:"#555" }}>Price Range Sample</span>
              <span style={{ fontSize:12,fontWeight:800,color:trendColor }}>{trendIcon} {trend.charAt(0).toUpperCase()+trend.slice(1)}</span>
            </div>
            <svg width="100%" height="52" viewBox="0 0 260 44" style={{ overflow:"visible" }}>
              <defs>
                <linearGradient id="sparkGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={trendColor} stopOpacity="0.2"/>
                  <stop offset="100%" stopColor={trendColor} stopOpacity="0"/>
                </linearGradient>
              </defs>
              <polygon points={`0,44 ${points} 260,44`} fill="url(#sparkGrad)" />
              <polyline points={points} fill="none" stroke={trendColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              {(() => { const lp=points.split(" "); const [lx,ly]=lp[lp.length-1].split(","); return <circle cx={lx} cy={ly} r="4" fill={trendColor} />; })()}
            </svg>
            <div style={{ display:"flex",justifyContent:"space-between",fontSize:10,color:"#ccc",marginTop:4 }}>
              <span>Low → high sample</span><span>Checked {mv.lastSold}</span>
            </div>
          </div>
        )}

        {error && (
          <div style={{ fontSize:11,color:"#b42318",marginBottom:12 }}>{error} — showing fallback data.</div>
        )}

        <Btn onClick={onClose} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Got it</Btn>
      </div>
    </div>
  );
}


// ─── SEED DATA ────────────────────────────────────────────────────────────────
// Mock seed data removed for production launch. Real data comes from Supabase.
const SEED_USERS = [];
const SEED_CARDS = [];
const SEED_TRANSACTIONS = [];

const SEED_SHIPMENTS = [];
const SEED_DISPUTES = [];
const SEED_RATINGS = [];
const SEED_MESSAGES = [];

const NOTIF_TYPES = {
  trade_proposed:   { icon:"🤝", color:"#00b894", label:"Trade Proposed"    },
  message:          { icon:"💬", color:"#3A7BD5", label:"New Message"        },
  shipped:          { icon:"📦", color:"#f0932b", label:"Item Shipped"       },
  delivered:        { icon:"📬", color:"#f9ca24", label:"Delivered"          },
  funds_released:   { icon:"💰", color:"#00b894", label:"Funds Released"     },
  rated:            { icon:"⭐", color:"#f9ca24", label:"New Rating"         },
  dispute_update:   { icon:"🚨", color:"#ff6b6b", label:"Dispute Update"     },
  wishlist_match:   { icon:"🔥", color:"#4A90D9", label:"Wishlist Match!"    },
};

const SEED_NOTIFICATIONS = [];

const TRACKING_STEPS = ["Label Created","Accepted","In Transit","Out for Delivery","Delivered"];
const trackingStepIndex = (status) =>
  status === "delivered" ? 4
  : status === "out_for_delivery" ? 3
  : status === "in_transit" ? 2
  : status === "accepted" || status === "label_created" ? 1
  : 0;
const shipmentStatusLabel = (status) =>
  status === "delivered" ? "Delivered"
  : status === "out_for_delivery" ? "Out for Delivery"
  : status === "in_transit" ? "In Transit"
  : status === "accepted" || status === "label_created" ? "Label created — ready to drop off"
  : "Label Pending";


const DEFAULT_USER_ID = "u1";

const TOP_NAV_ITEMS = [
  ["browse", "Browse"],
  ["trades", "Trades"],
  ["vault", "Vault"],
];
const BOTTOM_NAV_ITEMS = [
  ["wallet", "Wallet", "💰"],
  ["messages", "Messages", "💬"],
  ["shipping", "Ship", "📦"],
  ["account", "Account", "👤"],
];
const ALL_NAV_TABS = new Set([
  ...TOP_NAV_ITEMS.map(([id]) => id),
  ...BOTTOM_NAV_ITEMS.map(([id]) => id),
]);

const EMPTY_DB = {
  users: [],
  cards: [],
  transactions: [],
  shipments: [],
  disputes: [],
  ratings: [],
  messages: [],
  notifications: [],
  tradeProposals: [],
};
const fmt = (n) => n.toFixed(2);

/** Card IDs locked in any pending (or awaiting top-up) trade proposal. */
function pendingTradeCardIds(proposals) {
  const ids = new Set();
  for (const p of proposals || []) {
    if (p.status !== "pending" && p.status !== "pending_topup") continue;
    if (p.targetCardId) ids.add(p.targetCardId);
    for (const id of p.offeredCardIds || []) ids.add(id);
  }
  return ids;
}

function proposalCardIds(proposal) {
  const ids = [];
  if (proposal?.targetCardId) ids.push(proposal.targetCardId);
  for (const id of proposal?.offeredCardIds || []) ids.push(id);
  return [...new Set(ids)];
}

function cardNamesForIds(cards, ids) {
  return ids
    .map((id) => cards.find((c) => c.id === id)?.name)
    .filter(Boolean);
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function TradeAcceptedGuide({ proposal, cards, tradeFee, onPayFee, onGoShip, onClose }) {
  const names = cardNamesForIds(cards, proposalCardIds(proposal));
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 900, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div style={{ background: "#fff", borderRadius: "28px 28px 0 0", padding: "24px 20px 40px", width: "100%", maxWidth: 430, maxHeight: "90vh", overflowY: "auto" }}>
        <div style={{ textAlign: "center", marginBottom: 18 }}>
          <div style={{ fontSize: 48, marginBottom: 8 }}>🤝</div>
          <div style={{ fontWeight: 900, fontSize: 20, color: "#2C3E50" }}>Trade accepted!</div>
          <div style={{ fontSize: 13, color: "#888", marginTop: 8, lineHeight: 1.5 }}>
            Complete these steps so both figures ship safely.
          </div>
        </div>
        {names.length > 0 && (
          <div style={{ background: "#f7f9fc", borderRadius: 14, padding: "12px 14px", marginBottom: 16, fontSize: 12, color: "#555", fontWeight: 600 }}>
            {names.join(" ⇄ ")}
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 16 }}>
          <div style={{ background: "#EAF1FA", borderRadius: 16, padding: "14px 16px" }}>
            <div style={{ fontWeight: 800, fontSize: 14, color: "#2C3E50", marginBottom: 4 }}>1. Pay your ${fmt(tradeFee)} trade fee</div>
            <div style={{ fontSize: 12, color: "#666", lineHeight: 1.45, marginBottom: 12 }}>Each party pays ${fmt(tradeFee)} via card / Apple Pay.</div>
            <button type="button" onClick={onPayFee} style={{ width: "100%", background: "#2C3E50", border: "none", borderRadius: 12, padding: "12px", color: "#fff", fontWeight: 800, fontSize: 14, cursor: "pointer" }}>
              Pay ${fmt(tradeFee)} trade fee →
            </button>
          </div>
          <div style={{ background: "#fff8e6", borderRadius: 16, padding: "14px 16px" }}>
            <div style={{ fontWeight: 800, fontSize: 14, color: "#2C3E50", marginBottom: 4 }}>2. Generate your shipping label</div>
            <div style={{ fontSize: 12, color: "#666", lineHeight: 1.45, marginBottom: 12 }}>Open Ship — your card is ready. Tap Generate Label (addresses pre-filled).</div>
            <button type="button" onClick={onGoShip} style={{ width: "100%", background: "linear-gradient(135deg,#f0932b,#f9ca24)", border: "none", borderRadius: 12, padding: "12px", color: "#2C3E50", fontWeight: 800, fontSize: 14, cursor: "pointer" }}>
              Go to Ship → Generate Label
            </button>
          </div>
        </div>
        <button type="button" onClick={onClose} style={{ width: "100%", background: "#EEF2F7", border: "none", borderRadius: 12, padding: "12px", color: "#555", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>
          I’ll do this in a moment
        </button>
      </div>
    </div>
  );
}

function computeMatch(myCards, theirCard, myWishlist) {
  const tradeable = myCards.filter(c => c.wantsTrade);
  if (!tradeable.length) return 50;
  return Math.min(tradeable.reduce((best, mine) => {
    let s = Math.round(Math.min(mine.value, theirCard.value) / Math.max(mine.value, theirCard.value) * 40);
    s += Math.min(theirCard.tags.filter(t => myWishlist.includes(t)).length * 10, 30);
    if (mine.line !== theirCard.line) s += 10;
    s += Math.round((theirCard.isNew ? 1.0 : 0.6) * 20);
    return s > best ? s : best;
  }, 0), 100);
}

// ─── CYCLING SUBTITLE ─────────────────────────────────────────────────────────
const WORDS = [
  { text:"BUY", color:"#3A7BD5" }, { text:"SELL", color:"#00b894" },
  { text:"TRADE", color:"#4A90D9" }, { text:"COLLECT", color:"#2980B9" }, { text:"OBSESS", color:"#5B8DD9" },
];
function CyclingSubtitle() {
  const [idx, setIdx] = useState(0);
  const [key, setKey] = useState(0);
  useEffect(() => {
    const t = setInterval(() => {
      setIdx((i) => (i + 1) % WORDS.length);
      setKey((k) => k + 1);
    }, 2400);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="inhand-brand-subtitle">
      <span className="inhand-brand-subtitle-label">Collector marketplace</span>
      <span
        key={key}
        className="cycle-word"
        style={{ color: WORDS[idx].color }}
      >
        {WORDS[idx].text}
      </span>
    </div>
  );
}

// ─── SHARED STYLES ────────────────────────────────────────────────────────────
const IS = { background:"#fff", border:"1px solid #d8e0ea", borderRadius:14, padding:"12px 14px", fontSize:16, fontFamily:UI_FONT, fontWeight:500, color:"#15202b", width:"100%", minWidth:0, maxWidth:"100%", outline:"none", boxSizing:"border-box" };
const TS = (on) => ({ flex:1, background:on?"#2C3E50":"#E4EBF2", border:"none", borderRadius:10, padding:"9px", textAlign:"center", fontSize:12, fontWeight:700, color:on?"#fff":"#aaa", cursor:"pointer", transition:"all 0.15s" });
const Btn = ({ children, onClick, style = {}, type = "button", disabled }) => <button type={type} onClick={onClick} disabled={disabled} style={{ border:"none", borderRadius:12, padding:"12px", fontWeight:700, fontSize:14, cursor:disabled?"not-allowed":"pointer", fontFamily:UI_FONT, ...style }}>{children}</button>;

// ─── LISTING DETAIL (v1.6) ────────────────────────────────────────────────────
function ListingDetailView({ card, owner, myVault, onBack, onSendProposal, onBuy, onMessage, onOpenPhotos, onOpenVideo }) {
  const [sheet, setSheet] = useState(null);
  const [tradePicks, setTradePicks] = useState([]);
  const [topupAmount, setTopupAmount] = useState("0");
  const [tradeStep, setTradeStep] = useState("pick");
  const [msgText, setMsgText] = useState("");
  const [msgDone, setMsgDone] = useState(false);

  const closeSheet = () => {
    setSheet(null);
    setTradePicks([]);
    setTopupAmount("0");
    setTradeStep("pick");
    setMsgDone(false);
    setMsgText("");
  };

  const togglePick = (fig) => {
    setTradePicks((p) => (p.some((f) => f.id === fig.id) ? p.filter((f) => f.id !== fig.id) : [...p, fig]));
  };

  const myTotal = tradePicks.reduce((s, f) => s + f.value, 0);
  const gap = card.value - myTotal;
  const inMyFavour = gap < 0;
  const hasTopup = topupAmount && parseInt(topupAmount, 10) > 0;

  const topupChips = [0, Math.round(Math.abs(gap) * 0.25), Math.round(Math.abs(gap) * 0.5), Math.round(Math.abs(gap) * 0.75), Math.abs(gap)]
    .filter((v, i, a) => a.indexOf(v) === i && v >= 0);

  return (
    <div className="inhand-listing-detail" style={{ flex: 1, display: "flex", flexDirection: "column", overflowY: "auto", overflowX: "hidden", minWidth: 0, maxWidth: "100%", paddingBottom: 100 }}>
      <div className="inhand-listing-detail-hero" style={{ background: "linear-gradient(160deg,#1a2a3a 0%,#2C3E50 40%,#3A7BD5 100%)", minHeight: 300, display: "flex", alignItems: "center", justifyContent: "center", position: "relative", flexShrink: 0, paddingTop: "calc(12px + env(safe-area-inset-top, 0px))" }}>
        <button type="button" onClick={onBack} aria-label="Back" style={{ position: "absolute", top: "calc(14px + env(safe-area-inset-top, 0px))", left: 16, background: "rgba(255,255,255,0.15)", border: "none", borderRadius: "50%", width: 36, height: 36, color: "#fff", fontSize: 16, cursor: "pointer", zIndex: 2 }}>←</button>
        <div onClick={card.photos?.length ? onOpenPhotos : undefined} style={{ cursor: card.photos?.length ? "pointer" : "default", marginTop: 8 }}>
          <FigureImage card={card} size={120} borderRadius={20} onVideoOpen={onOpenVideo} />
        </div>
        <div style={{ position: "absolute", top: "calc(14px + env(safe-area-inset-top, 0px))", right: 16, display: "flex", flexDirection: "column", gap: 6, zIndex: 2 }}>
          {card.wantsTrade && <div style={{ background: "#00b894", borderRadius: 20, padding: "3px 10px", fontSize: 9, fontWeight: 800, color: "#fff" }}>TRADE</div>}
          {card.wantsBuy && <div style={{ background: "#3A7BD5", borderRadius: 20, padding: "3px 10px", fontSize: 9, fontWeight: 800, color: "#fff" }}>BUY</div>}
        </div>
      </div>

      <div style={{ background: "#fff", padding: 20, marginBottom: 12 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 900, fontSize: 19, color: "#2C3E50", lineHeight: 1.2, overflowWrap: "anywhere" }}>{card.name}</div>
            <div style={{ fontSize: 12, color: "#aaa", marginTop: 3 }}>{card.brand ? `${card.brand} · ` : ""}{card.line}</div>
          </div>
          <div style={{ textAlign: "right", flexShrink: 0, marginLeft: 12 }}>
            <div style={{ fontWeight: 900, fontSize: 24, color: "#2C3E50" }}>${card.value}</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
          <span style={{ fontSize: 10, fontWeight: 700, background: condBg(card.isNew), color: condColor(card.isNew), borderRadius: 8, padding: "3px 10px" }}>{condLabel(card.isNew)}</span>
          {!card.isNew && card.grade && <span style={{ fontSize: 10, fontWeight: 700, background: "#EAF1FA", color: "#3A7BD5", borderRadius: 8, padding: "3px 10px" }}>{card.grade}</span>}
        </div>
        {card.description && <div style={{ fontSize: 13, color: "#666", lineHeight: 1.7, marginBottom: 14 }}>{card.description}</div>}
        <div style={{ display: "flex", alignItems: "center", gap: 10, background: "#f9f9f9", borderRadius: 14, padding: "12px 14px" }}>
          <UserAvatar user={owner} size={40} />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 800, fontSize: 13, color: "#2C3E50", display: "flex", alignItems: "center", gap: 6 }}>
              {owner?.username} {owner?.verified && <VerifiedInHandBadge compact />}
            </div>
            <div style={{ fontSize: 11, color: "#aaa" }}>⭐ {owner?.rating} · {owner?.tradesCompleted || 0} trades · {owner?.location}</div>
          </div>
        </div>
      </div>

      <div className="inhand-listing-detail-actions" style={{ position: "fixed", bottom: 0, left: 0, right: 0, width: "100%", maxWidth: "100%", boxSizing: "border-box", background: "#fff", borderTop: "1px solid #E4EBF2", padding: "14px 20px calc(14px + env(safe-area-inset-bottom, 0px))", zIndex: 50 }}>
        <div style={{ display: "flex", gap: 10, maxWidth: 560, margin: "0 auto" }}>
          {card.wantsTrade && <button type="button" onClick={() => setSheet("trade")} style={{ flex: 1, background: "#EAF1FA", border: "2px solid #3A7BD5", borderRadius: 14, padding: "13px", fontWeight: 800, fontSize: 14, color: "#3A7BD5", cursor: "pointer" }}>⇄ Trade</button>}
          {card.wantsBuy && <button type="button" onClick={() => { onBuy(); }} style={{ flex: 2, background: "#2C3E50", border: "none", borderRadius: 14, padding: "13px", fontWeight: 800, fontSize: 14, color: "#fff", cursor: "pointer" }}>Buy ${card.value}</button>}
          <button type="button" onClick={() => setSheet("msg")} style={{ width: 50, background: "#EEF2F7", border: "none", borderRadius: 14, padding: "13px", fontSize: 17, cursor: "pointer" }}>💬</button>
        </div>
      </div>

      {sheet === "trade" && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 200, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
          <div style={{ background: "#fff", borderRadius: "28px 28px 0 0", width: "100%", maxWidth: 430, maxHeight: "92vh", overflowY: "auto", padding: "24px 20px 44px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              <div style={{ fontWeight: 800, fontSize: 18, color: "#2C3E50" }}>
                {tradeStep === "pick" ? "⇄ Build your offer" : tradeStep === "topup" ? "💰 Top-up" : tradeStep === "confirm" ? "Review Trade" : "🤝 Trade Proposed!"}
              </div>
              <button type="button" onClick={closeSheet} style={{ background: "#EEF2F7", border: "none", borderRadius: "50%", width: 32, height: 32, fontSize: 16, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ display: "flex", gap: 4, marginBottom: 20 }}>
              {["pick", "topup", "confirm"].map((s, i) => (
                <div key={s} style={{ flex: 1, height: 3, borderRadius: 2, background: ["pick", "topup", "confirm"].indexOf(tradeStep) >= i ? "#3A7BD5" : "#E4EBF2" }} />
              ))}
            </div>

            {tradeStep === "pick" && (
              <>
                <div style={{ background: "#EAF1FA", borderRadius: 14, padding: "12px 14px", marginBottom: 14, display: "flex", gap: 12, alignItems: "center" }}>
                  <FigureImage card={card} size={48} borderRadius={12} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: "#3A7BD5", marginBottom: 2 }}>THEY OFFER</div>
                    <div style={{ fontWeight: 800, fontSize: 13, color: "#2C3E50" }}>{card.name}</div>
                    <div style={{ fontSize: 11, color: "#aaa" }}><strong style={{ color: "#2C3E50" }}>${card.value}</strong></div>
                  </div>
                </div>
                <div style={{ fontWeight: 700, fontSize: 13, color: "#2C3E50", marginBottom: 2 }}>Pick figures from your vault</div>
                <div style={{ fontSize: 11, color: "#aaa", marginBottom: 12 }}>Select one or more to build your offer</div>
                {tradePicks.length > 0 && (
                  <div style={{ background: "#2C3E50", borderRadius: 14, padding: "10px 14px", marginBottom: 12, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontSize: 11, color: "rgba(255,255,255,0.6)" }}>{tradePicks.length} figure{tradePicks.length > 1 ? "s" : ""} selected</div>
                      <div style={{ fontWeight: 900, fontSize: 16, color: "#fff" }}>${myTotal} total</div>
                    </div>
                  </div>
                )}
                {myVault.length === 0 ? (
                  <div style={{ fontSize: 12, color: "#888", marginBottom: 18 }}>No trade listings in your vault yet. Enable ⇄ Trade on a figure first.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 18 }}>
                    {myVault.map((fig) => {
                      const sel = tradePicks.some((f) => f.id === fig.id);
                      const newTotal = sel ? tradePicks.filter((f) => f.id !== fig.id).reduce((s, f) => s + f.value, 0) : myTotal + fig.value;
                      const diff = newTotal - card.value;
                      return (
                        <button key={fig.id} type="button" onClick={() => togglePick(fig)} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", borderRadius: 16, border: `2px solid ${sel ? "#3A7BD5" : "#E4EBF2"}`, background: sel ? "#EAF1FA" : "#fff", cursor: "pointer", textAlign: "left", width: "100%" }}>
                          <FigureImage card={fig} size={44} borderRadius={12} />
                          <div style={{ flex: 1 }}>
                            <div style={{ fontWeight: 800, fontSize: 13, color: "#2C3E50" }}>{fig.name}</div>
                            <div style={{ fontSize: 10, color: "#aaa" }}>{fig.brand}{fig.grade ? ` · ${fig.grade}` : ""}</div>
                            <div style={{ fontWeight: 800, fontSize: 13, color: "#2C3E50", marginTop: 2 }}>${fig.value}</div>
                          </div>
                          <span style={{ fontSize: 9, fontWeight: 800, padding: "3px 8px", borderRadius: 8, background: sel ? "#EAF1FA" : Math.abs(diff) < 25 ? "#f0fff8" : diff > 0 ? "#f0fff8" : "#fff8e6", color: sel ? "#3A7BD5" : Math.abs(diff) < 25 ? "#00b894" : diff > 0 ? "#00b894" : "#f0932b" }}>
                            {sel ? "✓ Added" : Math.abs(diff) < 25 ? "≈ Even" : diff > 0 ? `+$${diff} your favour` : `-$${Math.abs(diff)}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                <button type="button" disabled={tradePicks.length === 0} onClick={() => setTradeStep("topup")} style={{ width: "100%", background: tradePicks.length > 0 ? "#2C3E50" : "#E4EBF2", border: "none", borderRadius: 14, padding: "14px", color: tradePicks.length > 0 ? "#fff" : "#aaa", fontWeight: 800, fontSize: 14, cursor: tradePicks.length > 0 ? "pointer" : "default" }}>
                  {tradePicks.length > 0 ? `Continue with ${tradePicks.length} figure${tradePicks.length > 1 ? "s" : ""} →` : "Select at least one figure"}
                </button>
              </>
            )}

            {tradeStep === "topup" && (
              <>
                <div style={{ background: Math.abs(gap) < 25 ? "#f0fff8" : inMyFavour ? "#f0fff8" : "#fff8e6", borderRadius: 12, padding: "10px 14px", marginBottom: 14, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: "#555" }}>Value difference</span>
                  <span style={{ fontSize: 15, fontWeight: 900, color: Math.abs(gap) < 25 ? "#00b894" : inMyFavour ? "#00b894" : "#f0932b" }}>
                    {Math.abs(gap) < 25 ? "≈ Even trade" : inMyFavour ? `$${Math.abs(gap)} in your favour` : `$${gap} in their favour`}
                  </span>
                </div>
                <div style={{ fontWeight: 700, fontSize: 13, color: "#2C3E50", marginBottom: 4 }}>
                  {Math.abs(gap) < 25 ? "Suggest a top-up? (optional)" : inMyFavour ? "Request a top-up from them" : "Offer a top-up to balance?"}
                </div>
                <div style={{ fontSize: 11, color: "#aaa", marginBottom: 12, lineHeight: 1.5 }}>They can accept, counter with a different amount, or skip. Up to 3 rounds of counters.</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                  {topupChips.map((amt) => (
                    <button key={amt} type="button" onClick={() => setTopupAmount(String(amt))} style={{ background: topupAmount === String(amt) ? "#2C3E50" : "#EEF2F7", border: "none", borderRadius: 20, padding: "6px 14px", fontSize: 11, fontWeight: 700, color: topupAmount === String(amt) ? "#fff" : "#888", cursor: "pointer" }}>
                      {amt === 0 ? "No top-up" : `$${amt}`}
                    </button>
                  ))}
                </div>
                <div style={{ position: "relative", marginBottom: 14 }}>
                  <span style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", fontWeight: 800, fontSize: 16, color: "#2C3E50" }}>$</span>
                  <input value={topupAmount} onChange={(e) => setTopupAmount(e.target.value.replace(/[^0-9]/g, ""))} placeholder="Custom amount" type="number" style={{ width: "100%", borderRadius: 12, border: "1.5px solid #E4EBF2", padding: "11px 14px 11px 28px", fontSize: 16, fontWeight: 800, color: "#2C3E50", outline: "none", fontFamily: "inherit" }} />
                </div>
                <div style={{ display: "flex", gap: 10 }}>
                  <button type="button" onClick={() => setTradeStep("pick")} style={{ flex: 1, background: "#EEF2F7", border: "none", borderRadius: 14, padding: "13px", fontWeight: 700, fontSize: 13, color: "#888", cursor: "pointer" }}>← Back</button>
                  <button type="button" onClick={() => setTradeStep("confirm")} style={{ flex: 2, background: "#2C3E50", border: "none", borderRadius: 14, padding: "13px", fontWeight: 800, fontSize: 13, color: "#fff", cursor: "pointer" }}>
                    {hasTopup ? `Continue · $${topupAmount} top-up` : "Continue →"}
                  </button>
                </div>
              </>
            )}

            {tradeStep === "confirm" && (
              <>
                <div style={{ background: "#f9f9f9", borderRadius: 16, padding: 14, marginBottom: 14 }}>
                  {tradePicks.map((f) => (
                    <div key={f.id} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                      <FigureImage card={f} size={34} borderRadius={10} />
                      <div style={{ flex: 1, fontWeight: 700, fontSize: 12, color: "#2C3E50" }}>{f.name}</div>
                      <div style={{ fontWeight: 800, fontSize: 13, color: "#2C3E50" }}>${f.value}</div>
                    </div>
                  ))}
                  {hasTopup && (
                    <div style={{ display: "flex", alignItems: "center", gap: 10, paddingTop: 8, borderTop: "1px solid #ebebeb" }}>
                      <div style={{ width: 34, height: 34, borderRadius: 10, background: "#f0fff8", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>💰</div>
                      <div style={{ flex: 1, fontWeight: 700, fontSize: 12, color: "#00b894" }}>Top-up suggestion</div>
                      <div style={{ fontWeight: 800, fontSize: 13, color: "#00b894" }}>${topupAmount}</div>
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 10 }}>
                  <button type="button" onClick={() => setTradeStep("topup")} style={{ flex: 1, background: "#EEF2F7", border: "none", borderRadius: 14, padding: "13px", fontWeight: 700, fontSize: 13, color: "#888", cursor: "pointer" }}>← Back</button>
                  <button type="button" onClick={() => { onSendProposal({ offeredCardIds: tradePicks.map((f) => f.id), topupSuggested: parseInt(topupAmount, 10) || 0 }); setTradeStep("done"); }} style={{ flex: 2, background: "#2C3E50", border: "none", borderRadius: 14, padding: "13px", fontWeight: 800, fontSize: 13, color: "#fff", cursor: "pointer" }}>🤝 Send Proposal</button>
                </div>
              </>
            )}

            {tradeStep === "done" && (
              <div style={{ textAlign: "center", padding: "16px 0" }}>
                <div style={{ fontSize: 64, marginBottom: 14 }}>🤝</div>
                <div style={{ fontWeight: 900, fontSize: 20, color: "#2C3E50", marginBottom: 8 }}>Trade Proposed!</div>
                <div style={{ fontSize: 13, color: "#888", lineHeight: 1.7, marginBottom: 20 }}>
                  {owner?.username} has been notified.
                  {hasTopup ? ` They can accept, counter, or skip your $${topupAmount} top-up.` : " They have 48 hours to accept or decline."}
                </div>
                <button type="button" onClick={closeSheet} style={{ width: "100%", background: "#2C3E50", border: "none", borderRadius: 14, padding: "14px", color: "#fff", fontWeight: 800, fontSize: 14, cursor: "pointer" }}>Done</button>
              </div>
            )}
          </div>
        </div>
      )}

      {sheet === "msg" && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 200, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
          <div style={{ background: "#fff", borderRadius: "28px 28px 0 0", width: "100%", maxWidth: 430, padding: "24px 20px 44px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
              <div style={{ fontWeight: 800, fontSize: 18, color: "#2C3E50" }}>💬 Message Seller</div>
              <button type="button" onClick={closeSheet} style={{ background: "#EEF2F7", border: "none", borderRadius: "50%", width: 32, height: 32, fontSize: 16, cursor: "pointer" }}>✕</button>
            </div>
            {!msgDone ? (
              <>
                <textarea value={msgText} onChange={(e) => setMsgText(e.target.value)} placeholder="Ask about condition, authenticity, shipping timeline…" rows={4} style={{ width: "100%", borderRadius: 12, border: "1.5px solid #E4EBF2", padding: 12, fontSize: 13, fontFamily: "inherit", resize: "none", lineHeight: 1.5, marginBottom: 16, outline: "none" }} />
                <button type="button" disabled={!msgText.trim()} onClick={() => { onMessage(msgText.trim()); setMsgDone(true); }} style={{ width: "100%", background: msgText.trim() ? "#2C3E50" : "#E4EBF2", border: "none", borderRadius: 14, padding: "14px", color: msgText.trim() ? "#fff" : "#aaa", fontWeight: 800, fontSize: 14, cursor: msgText.trim() ? "pointer" : "default" }}>Send Message</button>
              </>
            ) : (
              <div style={{ textAlign: "center", padding: "16px 0" }}>
                <div style={{ fontSize: 48, marginBottom: 12 }}>📨</div>
                <div style={{ fontWeight: 800, fontSize: 16, color: "#2C3E50", marginBottom: 8 }}>Message sent!</div>
                <button type="button" onClick={closeSheet} style={{ width: "100%", background: "#2C3E50", border: "none", borderRadius: 14, padding: "14px", color: "#fff", fontWeight: 800, fontSize: 14, cursor: "pointer" }}>Done</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── CHECKOUT MODAL (card via Stripe Checkout — no prepaid wallet) ─────────────
function CheckoutModal({ card, seller, onPayWithCard, onClose }) {
  const [busy, setBusy] = useState(false);

  const fee = parseFloat((card.value * PLATFORM_FEE).toFixed(2));
  const shippingRate = getShippingRate(card.value) || { price: 0, label: "USPS", insurance: 0 };
  const shipping = Number(shippingRate.price) || 0;
  const insurance = getInsuranceCost(card.value);
  const total = parseFloat((card.value + fee).toFixed(2));
  const grandTotal = parseFloat((total + shipping + insurance).toFixed(2));

  const handlePay = async () => {
    setBusy(true);
    try {
      await onPayWithCard();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.55)", zIndex:600, display:"flex", alignItems:"flex-end", justifyContent:"center" }}>
      <div style={{ background:"#fff", borderRadius:"28px 28px 0 0", padding:"24px 20px 40px", width:"100%", maxWidth:430 }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:20 }}>
          <div style={{ fontWeight:800, fontSize:18, color:"#2C3E50" }}>Review Purchase</div>
          <button onClick={onClose} disabled={busy} style={{ background:"#E4EBF2", border:"none", borderRadius:"50%", width:32, height:32, fontSize:16, cursor:"pointer" }}>✕</button>
        </div>

        <>
            <div style={{ background:"#f9f9f9", borderRadius:18, padding:"16px", marginBottom:16, display:"flex", gap:14, alignItems:"center" }}>
              <FigureImage card={card} size={60} borderRadius={14} />
              <div>
                <div style={{ fontWeight:800, fontSize:15, color:"#2C3E50" }}>{card.name}</div>
                <div style={{ fontSize:11, color:"#aaa" }}>{card.line} · {condLabel(card.isNew)}</div>
                <div style={{ fontWeight:800, fontSize:14, color:lc(card.line).from, marginTop:4 }}>${card.value}</div>
              </div>
            </div>
            <div style={{ display:"flex", alignItems:"center", gap:10, background:"#f9f9f9", borderRadius:14, padding:"10px 14px", marginBottom:16 }}>
              <span style={{ fontSize:22 }}>{seller.avatar}</span>
              <div>
                <div style={{ fontWeight:700, fontSize:12, color:"#2C3E50" }}>Seller: {seller.username}</div>
                <div style={{ fontSize:10, color:"#aaa" }}>⭐ {seller.rating} · {seller.tradesCompleted} transactions</div>
              </div>
            </div>
            <div style={{ background:"#f9f9f9", borderRadius:14, padding:"14px", marginBottom:12 }}>
              {[
                ["Item price", `$${card.value}`],
                [`In Hand fee (${(PLATFORM_FEE*100).toFixed(0)}%)`, `$${fmt(fee)}`],
                [`USPS Ground shipping (buyer pays)`, `$${fmt(shipping)}`],
                [`  ${shippingRate.label}`, ""],
                ...(insurance > 0 ? [[`USPS Shipping insurance`, `$${fmt(insurance)}`]] : []),
              ].map(([l,v])=> v ? (
                <div key={l} style={{ display:"flex", justifyContent:"space-between", marginBottom:8 }}>
                  <span style={{ fontSize:13, color:"#888" }}>{l}</span><span style={{ fontSize:13, fontWeight:700, color:"#2C3E50" }}>{v}</span>
                </div>
              ) : <div key={l} style={{ fontSize:10, color:"#aaa", marginBottom:8, marginTop:-4 }}>{l}</div>)}
              <div style={{ borderTop:"1px solid #ebebeb", paddingTop:10, display:"flex", justifyContent:"space-between" }}>
                <span style={{ fontWeight:800, fontSize:14, color:"#2C3E50" }}>Total (you pay)</span>
                <span style={{ fontWeight:900, fontSize:16, color:"#2C3E50" }}>${fmt(grandTotal)}</span>
              </div>
              <div style={{ marginTop:8, display:"flex", justifyContent:"space-between" }}>
                <span style={{ fontSize:12, color:"#aaa" }}>Seller receives</span>
                <span style={{ fontSize:12, fontWeight:700, color:"#00b894" }}>${fmt(parseFloat((card.value * (1-PLATFORM_FEE)).toFixed(2)))}</span>
              </div>
            </div>
            <div style={{ background:"#fff8e6", borderRadius:12, padding:"10px 14px", marginBottom:12, display:"flex", gap:10, alignItems:"flex-start" }}>
              <span style={{ fontSize:18 }}>🔒</span>
              <div>
                <div style={{ fontWeight:700, fontSize:12, color:"#f0932b" }}>Escrow Protection</div>
                <div style={{ fontSize:11, color:"#888", marginTop:2 }}>Your payment is held safely until USPS tracking confirms delivery. Seller gets paid only when you receive it.</div>
              </div>
            </div>
            <div style={{ background:"#EAF1FA", borderRadius:12, padding:"10px 14px", marginBottom:20, fontSize:11, color:"#555", lineHeight:1.5 }}>
              Next step stays <strong>in the app</strong> — enter your card and US ship-to address here. Card numbers go only to Stripe, never stored in In Hand.
            </div>
            <Btn onClick={handlePay} disabled={busy} style={{ background:"#2C3E50", color:"#fff", width:"100%", opacity:busy?0.7:1 }}>
              {busy ? "Opening…" : `Continue to pay · $${fmt(grandTotal)}`}
            </Btn>
        </>
      </div>
    </div>
  );
}

// ─── TOP-UP COUNTER MODAL ─────────────────────────────────────────────────────
function CounterTopupModal({ proposal, onSubmit, onClose }) {
  const [amount, setAmount] = useState(String(proposal.topupSuggested || 0));
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.55)", zIndex:650, display:"flex", alignItems:"flex-end", justifyContent:"center" }}>
      <div style={{ background:"#fff", borderRadius:"28px 28px 0 0", padding:"24px 20px 40px", width:"100%", maxWidth:430 }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:16 }}>
          <div style={{ fontWeight:800, fontSize:18, color:"#2C3E50" }}>Counter top-up</div>
          <button type="button" onClick={onClose} style={{ background:"#E4EBF2", border:"none", borderRadius:"50%", width:32, height:32, fontSize:16, cursor:"pointer" }}>✕</button>
        </div>
        <div style={{ fontSize:12, color:"#888", marginBottom:12 }}>They suggested ${proposal.topupSuggested}. Offer a different amount (round {(proposal.topupCounterRound || 0) + 1} of 3).</div>
        <div style={{ position:"relative", marginBottom:16 }}>
          <span style={{ position:"absolute", left:14, top:"50%", transform:"translateY(-50%)", fontWeight:800, fontSize:16, color:"#2C3E50" }}>$</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ""))} type="number" style={{ width:"100%", borderRadius:12, border:"1.5px solid #E4EBF2", padding:"11px 14px 11px 28px", fontSize:16, fontWeight:800, outline:"none", fontFamily:"inherit" }} />
        </div>
        <button type="button" onClick={() => onSubmit(parseInt(amount, 10) || 0)} style={{ width:"100%", background:"#2C3E50", border:"none", borderRadius:14, padding:"14px", color:"#fff", fontWeight:800, fontSize:14, cursor:"pointer" }}>Send Counter</button>
      </div>
    </div>
  );
}

// ─── TRADE SWEETENER MODAL ────────────────────────────────────────────────────
function TradeSweetenerModal({ myFigure, theirFigure, theirOwner, myUser, onConfirm, onClose }) {
  const [step, setStep] = useState("review"); // review | method | pin | success
  const [useWallet, setUseWallet] = useState(false);
  const [payMethod, setPayMethod] = useState(myUser.paymentMethods.find(p=>p.isDefault) || null);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState(false);

  const myVal = myFigure.value;
  const theirVal = theirFigure.value;
  const diff = theirVal - myVal; // positive = I owe them, negative = they owe me
  const iOwe = diff > 0;
  const sweetener = Math.abs(diff);
  const sweetenerFee = sweetener > 0 ? parseFloat((sweetener * PLATFORM_FEE).toFixed(2)) : 0;
  const fee = parseFloat((sweetenerFee + TRADE_FEE).toFixed(2)); // sweetener 5% + $2 trade fee
  const total = parseFloat((sweetener + fee).toFixed(2));
  const canAffordWallet = myUser.walletBalance >= total;

  const handleNext = () => {
    if (step==="review") { setStep("method"); return; }
    if (step==="method") { setStep(iOwe ? "pin" : "success"); if(!iOwe) onConfirm({ sweetener:0, fee:0, payMethod:"none" }); return; }
    if (step==="pin") {
      if (pin!=="1234") { setPinError(true); setTimeout(()=>setPinError(false),1200); setPin(""); return; }
      setStep("success");
      onConfirm({ sweetener, fee, total, payMethod: useWallet?"wallet":payMethod?.type||"card" });
    }
  };

  const {from: myFrom} = lc(myFigure.line);
  const {from: theirFrom} = lc(theirFigure.line);

  if (step==="success") return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:600,display:"flex",alignItems:"center",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:28,padding:"40px 28px",maxWidth:360,width:"90%",textAlign:"center" }}>
        <div style={{ fontSize:64,marginBottom:16 }}>🤝</div>
        <div style={{ fontWeight:900,fontSize:22,color:"#2C3E50",marginBottom:8 }}>Trade Confirmed!</div>
        <div style={{ fontSize:13,color:"#aaa",marginBottom:6 }}>
          <strong style={{color:"#2C3E50"}}>{myFigure.name}</strong> ⇄ <strong style={{color:"#2C3E50"}}>{theirFigure.name}</strong>
        </div>
        {iOwe && <div style={{ fontSize:13,color:"#aaa",marginBottom:24 }}>Sweetener paid: <strong style={{color:"#00b894"}}>${fmt(total)}</strong></div>}
        {!iOwe && sweetener > 0 && <div style={{ fontSize:13,color:"#aaa",marginBottom:24 }}>You'll receive: <strong style={{color:"#00b894"}}>${fmt(sweetener)}</strong></div>}
        <Btn onClick={onClose} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Done</Btn>
      </div>
    </div>
  );

  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:600,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 40px",width:"100%",maxWidth:430,maxHeight:"90vh",overflowY:"auto" }}>
        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20 }}>
          <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>
            {step==="review" ? "Trade + Sweetener" : step==="method" ? "Pay the Difference" : "Confirm PIN"}
          </div>
          <button onClick={onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
        </div>

        {/* STEP: REVIEW */}
        {step==="review" && (
          <>
            {/* The swap */}
            <div style={{ display:"grid",gridTemplateColumns:"1fr auto 1fr",gap:10,alignItems:"center",marginBottom:16 }}>
              <div style={{ background:lc(myFigure.line).light,borderRadius:16,padding:"14px 12px",textAlign:"center" }}>
                <div style={{ fontSize:10,fontWeight:700,color:"#aaa",marginBottom:6,letterSpacing:0.8 }}>YOU GIVE</div>
                <div style={{ fontSize:36,marginBottom:6 }}>{myFigure.image}</div>
                <div style={{ fontWeight:800,fontSize:12,color:"#2C3E50",lineHeight:1.2 }}>{myFigure.name}</div>
                <div style={{ fontWeight:800,fontSize:13,color:myFrom,marginTop:4 }}>${myFigure.value}</div>
              </div>
              <div style={{ textAlign:"center" }}>
                <div style={{ fontSize:24 }}>⇄</div>
              </div>
              <div style={{ background:lc(theirFigure.line).light,borderRadius:16,padding:"14px 12px",textAlign:"center" }}>
                <div style={{ fontSize:10,fontWeight:700,color:"#aaa",marginBottom:6,letterSpacing:0.8 }}>YOU GET</div>
                <div style={{ fontSize:36,marginBottom:6 }}>{theirFigure.image}</div>
                <div style={{ fontWeight:800,fontSize:12,color:"#2C3E50",lineHeight:1.2 }}>{theirFigure.name}</div>
                <div style={{ fontWeight:800,fontSize:13,color:theirFrom,marginTop:4 }}>${theirFigure.value}</div>
              </div>
            </div>

            {/* Sweetener breakdown */}
            <div style={{ background: iOwe?"#fff8e6":"#f0fff8", border:`1.5px solid ${iOwe?"#f9ca24":"#00b894"}`, borderRadius:16,padding:"14px",marginBottom:16 }}>
              <div style={{ fontWeight:800,fontSize:13,color:"#2C3E50",marginBottom:10 }}>
                {iOwe ? "⚖️ You owe a sweetener" : sweetener>0 ? "⚖️ You receive a sweetener" : "⚖️ Even trade — no sweetener needed!"}
              </div>
              {[
                ["Their figure", `$${theirVal}`],
                ["Your figure", `$${myVal}`],
                ["Difference", `$${sweetener}`],
                ...(sweetener > 0 && iOwe ? [[`In Hand fee (${(PLATFORM_FEE*100).toFixed(0)}% of sweetener)`, `$${fmt(sweetenerFee)}`]] : []),
                ["In Hand trade fee (per party)", `$${fmt(TRADE_FEE)}`],
                ["Shipping (each ships their figure)", "Split equally"],
              ].map(([l,v])=>(
                <div key={l} style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
                  <span style={{ fontSize:12,color:"#888" }}>{l}</span>
                  <span style={{ fontSize:12,fontWeight:700,color:"#2C3E50" }}>{v}</span>
                </div>
              ))}
              {sweetener > 0 && (
                <div style={{ borderTop:`1px solid ${iOwe?"#f9ca2444":"#00b89444"}`,paddingTop:10,display:"flex",justifyContent:"space-between" }}>
                  <span style={{ fontWeight:800,fontSize:14,color:"#2C3E50" }}>{iOwe?"You pay total":"You receive"}</span>
                  <span style={{ fontWeight:900,fontSize:16,color:iOwe?"#f0932b":"#00b894" }}>${iOwe?fmt(total):fmt(sweetener)}</span>
                </div>
              )}
              {sweetener === 0 && (
                <div style={{ borderTop:"1px solid #E4EBF2",paddingTop:10,display:"flex",justifyContent:"space-between" }}>
                  <span style={{ fontWeight:800,fontSize:14,color:"#2C3E50" }}>Total fees each</span>
                  <span style={{ fontWeight:900,fontSize:16,color:"#3A7BD5" }}>${fmt(TRADE_FEE)} + shipping</span>
                </div>
              )}
            </div>

            {/* Other trader */}
            <div style={{ display:"flex",alignItems:"center",gap:10,background:"#f9f9f9",borderRadius:14,padding:"10px 14px",marginBottom:20 }}>
              <span style={{ fontSize:22 }}>{theirOwner.avatar}</span>
              <div>
                <div style={{ fontWeight:700,fontSize:12,color:"#2C3E50" }}>Trading with: {theirOwner.username}</div>
                <div style={{ fontSize:10,color:"#aaa" }}>⭐ {theirOwner.rating} · {theirOwner.tradesCompleted} trades</div>
              </div>
            </div>

            <Btn onClick={handleNext} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>
              {iOwe ? `Continue — Pay $${fmt(total)} sweetener →` : sweetener>0 ? "Confirm — Receive sweetener →" : "Confirm Even Trade 🤝"}
            </Btn>
          </>
        )}

        {/* STEP: METHOD (only shown if iOwe) */}
        {step==="method" && iOwe && (
          <>
            <div style={{ background:"#fff8e6",borderRadius:14,padding:"12px 14px",marginBottom:16,display:"flex",justifyContent:"space-between",alignItems:"center" }}>
              <span style={{ fontSize:13,color:"#888",fontWeight:600 }}>Sweetener to pay</span>
              <span style={{ fontWeight:900,fontSize:18,color:"#f0932b" }}>${fmt(total)}</span>
            </div>
            <div onClick={()=>{ if(canAffordWallet) setUseWallet(true); }} style={{ background:useWallet?"#f0fff8":"#f9f9f9",border:`2px solid ${useWallet?"#00b894":"transparent"}`,borderRadius:16,padding:"14px 16px",marginBottom:10,cursor:canAffordWallet?"pointer":"default",opacity:canAffordWallet?1:0.65,display:"flex",alignItems:"center",gap:12 }}>
              <div style={{ fontSize:28 }}>💰</div>
              <div style={{ flex:1 }}>
                <div style={{ fontWeight:800,fontSize:13,color:"#2C3E50" }}>Pay from sale earnings</div>
                <div style={{ fontSize:11,color:canAffordWallet?"#00b894":"#ff6b6b",fontWeight:700 }}>Wallet: ${fmt(myUser.walletBalance)} {!canAffordWallet&&"— use card below"}</div>
                <div style={{ fontSize:10,color:"#aaa",marginTop:4 }}>Only past sale payouts — not prepaid top-ups.</div>
              </div>
              {useWallet&&canAffordWallet&&<div style={{ width:20,height:20,borderRadius:"50%",background:"#00b894",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,color:"#fff" }}>✓</div>}
            </div>
            {myUser.paymentMethods.map(pm=>(
              <div key={pm.id} onClick={()=>{setUseWallet(false);setPayMethod(pm);}} style={{ background:(!useWallet&&payMethod?.id===pm.id)?"#EAF1FA":"#f9f9f9",border:`2px solid ${(!useWallet&&payMethod?.id===pm.id)?"#3A7BD5":"transparent"}`,borderRadius:16,padding:"14px 16px",marginBottom:10,cursor:"pointer",display:"flex",alignItems:"center",gap:12 }}>
                <div style={{ fontSize:24 }}>{pm.type==="paypal"?"💙":"💳"}</div>
                <div style={{ flex:1 }}>
                  <div style={{ fontWeight:800,fontSize:13,color:"#2C3E50" }}>{pm.type==="paypal"?`PayPal · ${pm.email}`:`${pm.brand} ···· ${pm.last4}`}</div>
                  {pm.expiry&&<div style={{ fontSize:11,color:"#aaa" }}>Expires {pm.expiry}</div>}
                </div>
                {(!useWallet&&payMethod?.id===pm.id)&&<div style={{ width:20,height:20,borderRadius:"50%",background:"#3A7BD5",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,color:"#fff" }}>✓</div>}
              </div>
            ))}
            <div style={{ border:"1.5px dashed #ddd",borderRadius:16,padding:"12px 16px",marginBottom:20,display:"flex",alignItems:"center",gap:10,cursor:"pointer",color:"#aaa" }}>
              <span style={{ fontSize:20 }}>➕</span><span style={{ fontSize:13,fontWeight:600 }}>Add new card</span>
            </div>
            <Btn onClick={handleNext} style={{ background:"linear-gradient(135deg,#f9ca24,#f0932b)",color:"#fff",width:"100%" }}>Pay ${fmt(total)} sweetener →</Btn>
          </>
        )}

        {/* STEP: PIN */}
        {step==="pin" && (
          <>
            <div style={{ textAlign:"center",marginBottom:24 }}>
              <div style={{ fontSize:44,marginBottom:12 }}>🔒</div>
              <div style={{ fontWeight:700,fontSize:14,color:"#555" }}>Confirm your PIN</div>
              <div style={{ fontSize:11,color:"#aaa",marginTop:4 }}>Paying ${fmt(total)} sweetener · {useWallet?"Wallet":payMethod?`${payMethod.brand||"PayPal"} ····${payMethod.last4||""}`:"Card"}</div>
            </div>
            <div style={{ display:"flex",gap:10,justifyContent:"center",marginBottom:24 }}>
              {[0,1,2,3].map(i=>(
                <div key={i} style={{ width:52,height:60,borderRadius:14,background:pinError?"#fff0f0":"#f7f7f7",border:`2px solid ${pinError?"#ff6b6b":pin.length>i?"#2C3E50":"#DCE6F0"}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:24,fontWeight:900,color:pinError?"#ff6b6b":"#2C3E50",transition:"all 0.2s" }}>
                  {pin.length>i?"●":""}
                </div>
              ))}
            </div>
            {pinError&&<div style={{ textAlign:"center",color:"#ff6b6b",fontSize:12,fontWeight:700,marginBottom:12 }}>Incorrect PIN. Try again.</div>}
            <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:12 }}>
              {["1","2","3","4","5","6","7","8","9","","0","⌫"].map((k,i)=>(
                <button key={i} onClick={()=>{ if(!k) return; if(k==="⌫"){setPin(p=>p.slice(0,-1));} else if(pin.length<4){const np=pin+k; setPin(np); if(np.length===4) setTimeout(()=>handleNext(),120);} }} style={{ background:k?"#f7f7f7":"transparent",border:"none",borderRadius:14,padding:"16px",fontSize:20,fontWeight:700,color:"#2C3E50",cursor:k?"pointer":"default" }}>{k}</button>
              ))}
            </div>
            <div style={{ textAlign:"center",fontSize:11,color:"#ccc" }}>Hint: PIN is 1234</div>
          </>
        )}
      </div>
    </div>
  );
}

// ─── ADD CARD / USER MODALS ───────────────────────────────────────────────────
// ─── PHOTO UTILITIES ─────────────────────────────────────────────────────────

// ── Compression ──────────────────────────────────────────────────────────────
// Dev note: swap compressImage() for a Cloudinary direct upload in production.
// Store the returned URL string instead of base64.
async function compressImage(file) {
  return new Promise((res, rej) => {
    const canvas = document.createElement("canvas");
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const MAX = 1200;
      let { width, height } = img;
      if (width > MAX || height > MAX) {
        if (width > height) { height = Math.round(height * MAX / width); width = MAX; }
        else { width = Math.round(width * MAX / height); height = MAX; }
      }
      canvas.width = width; canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob(blob => blob ? res(blob) : rej(new Error("Compression failed")), "image/jpeg", 0.82);
    };
    img.onerror = rej;
    img.src = url;
  });
}

// ── Upload ────────────────────────────────────────────────────────────────────
// Dev: replace uploadPhoto with Cloudinary upload:
//   const form = new FormData();
//   form.append("file", compressedBlob);
//   form.append("upload_preset", "inhand_listings");
//   const res = await fetch("https://api.cloudinary.com/v1_1/YOUR_CLOUD/image/upload", { method:"POST", body:form });
//   const { secure_url } = await res.json();
//   return secure_url;   // store this URL instead of base64
async function uploadPhoto(file, onProgress) {
  // MOCK — simulates network upload with progress ticks
  const compressed = await compressImage(file);
  const originalKB = Math.round(file.size / 1024);
  const compressedKB = Math.round(compressed.size / 1024);
  console.log(`[Photo] Compressed ${originalKB}KB → ${compressedKB}KB`);

  // Simulate upload progress 0 → 100 over ~1.2s
  return new Promise((res) => {
    let pct = 0;
    const tick = setInterval(() => {
      pct = Math.min(pct + Math.random() * 25 + 10, 100);
      onProgress(Math.round(pct));
      if (pct >= 100) {
        clearInterval(tick);
        // Return base64 in demo — Cloudinary returns a URL in production
        const reader = new FileReader();
        reader.onload = () => res(reader.result);
        reader.readAsDataURL(compressed);
      }
    }, 200);
  });
}

// ─── PHOTO PICKER ────────────────────────────────────────────────────────────
function PhotoPicker({ photos, onChange, maxPhotos = 4 }) {
  const inputRef = useRef(null);
  const [dragging, setDragging]   = useState(false);
  const [uploading, setUploading] = useState([]); // [{ name, progress }]
  const [error, setError]         = useState("");

  const handleFiles = async (files) => {
    setError("");
    const valid = Array.from(files)
      .filter(f => f.type.startsWith("image/"))
      .slice(0, maxPhotos - photos.length);

    if (!valid.length) return;

    // Check file sizes before upload — warn if > 20MB
    const tooBig = valid.filter(f => f.size > 20 * 1024 * 1024);
    if (tooBig.length) { setError(`${tooBig.length} file(s) are too large. Max 20MB per photo.`); return; }

    // Start upload queue
    const uploadSlots = valid.map(f => ({ name: f.name, progress: 0 }));
    setUploading(uploadSlots);

    const results = await Promise.all(valid.map((file, i) =>
      uploadPhoto(file, (pct) => {
        setUploading(prev => prev.map((s, j) => j === i ? { ...s, progress: pct } : s));
      })
    ));

    setUploading([]);
    onChange([...photos, ...results].slice(0, maxPhotos));
  };

  const removePhoto = (i) => onChange(photos.filter((_, idx) => idx !== i));
  const moveLeft    = (i) => {
    if (i === 0) return;
    const p = [...photos]; [p[i-1], p[i]] = [p[i], p[i-1]]; onChange(p);
  };

  return (
    <div>
      {/* Header */}
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:8 }}>
        <div style={{ fontSize:11, fontWeight:700, color:"#aaa", letterSpacing:0.8 }}>
          PHOTOS ({photos.length}/{maxPhotos}) · First photo is the cover
        </div>
        {photos.length > 0 && (
          <div style={{ fontSize:10, color:"#00b894", fontWeight:700 }}>
            ✓ {photos.length} uploaded
          </div>
        )}
      </div>

      {/* Photo grid */}
      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8, marginBottom:10 }}>

        {/* Existing photos */}
        {photos.map((src, i) => (
          <div key={i} style={{ position:"relative", borderRadius:14, overflow:"hidden", aspectRatio:"1", background:"#E4EBF2", boxShadow: i===0?"0 0 0 2px #2C3E50":"none" }}>
            <img src={src} alt={`${i + 1}`} style={{ width:"100%", height:"100%", objectFit:"cover" }} />
            {i === 0 && (
              <div style={{ position:"absolute", top:6, left:6, background:"#2C3E50", borderRadius:6, fontSize:9, padding:"2px 7px", color:"#fff", fontWeight:700 }}>COVER</div>
            )}
            <div style={{ position:"absolute", top:6, right:6, display:"flex", gap:4 }}>
              {i > 0 && (
                <button onClick={()=>moveLeft(i)} title="Make cover" style={{ width:26, height:26, borderRadius:"50%", background:"rgba(255,255,255,0.92)", border:"none", fontSize:11, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center" }}>⬆</button>
              )}
              <button onClick={()=>removePhoto(i)} style={{ width:26, height:26, borderRadius:"50%", background:"rgba(255,255,255,0.92)", border:"none", fontSize:12, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", color:"#ff6b6b" }}>✕</button>
            </div>
          </div>
        ))}

        {/* Uploading slots */}
        {uploading.map((slot, i) => (
          <div key={`up-${i}`} style={{ borderRadius:14, background:"#EAF1FA", border:"2px solid #A8C8E8", aspectRatio:"1", display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:10, padding:12 }}>
            {/* Circular progress */}
            <div style={{ position:"relative", width:44, height:44 }}>
              <svg width="44" height="44" style={{ transform:"rotate(-90deg)" }}>
                <circle cx="22" cy="22" r="18" fill="none" stroke="#DCE6F0" strokeWidth="4" />
                <circle cx="22" cy="22" r="18" fill="none" stroke="#3A7BD5" strokeWidth="4"
                  strokeDasharray={`${2 * Math.PI * 18}`}
                  strokeDashoffset={`${2 * Math.PI * 18 * (1 - slot.progress / 100)}`}
                  strokeLinecap="round"
                  style={{ transition:"stroke-dashoffset 0.2s" }}
                />
              </svg>
              <div style={{ position:"absolute", inset:0, display:"flex", alignItems:"center", justifyContent:"center", fontSize:11, fontWeight:800, color:"#3A7BD5" }}>{slot.progress}%</div>
            </div>
            <div style={{ fontSize:10, color:"#888", fontWeight:600, textAlign:"center", lineHeight:1.3 }}>
              Uploading…<br/>
              <span style={{ color:"#aaa", fontWeight:400 }}>{slot.name.slice(0,16)}</span>
            </div>
          </div>
        ))}

        {/* Add photo tile */}
        {photos.length + uploading.length < maxPhotos && (
          <div
            onClick={() => inputRef.current?.click()}
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files); }}
            style={{ borderRadius:14, border:`2px dashed ${dragging?"#3A7BD5":"#ddd"}`, background:dragging?"#EAF1FA":"#fafafa", display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", aspectRatio:"1", cursor:"pointer", transition:"all 0.15s", gap:8 }}
          >
            <div style={{ fontSize:30 }}>📷</div>
            <div style={{ fontSize:11, fontWeight:700, color:"#aaa", textAlign:"center", lineHeight:1.4 }}>
              {photos.length === 0 ? "Add photos" : "Add more"}
            </div>
            <div style={{ fontSize:9, color:"#ccc", textAlign:"center" }}>Camera or gallery</div>
          </div>
        )}
      </div>

      {/* Error */}
      {error && (
        <div style={{ background:"#fff0f0", border:"1.5px solid #ff6b6b", borderRadius:10, padding:"8px 12px", marginBottom:8, fontSize:11, color:"#ff6b6b", fontWeight:600 }}>
          ⚠️ {error}
        </div>
      )}

      {/* Tips */}
      {photos.length === 0 && !uploading.length && (
        <div style={{ background:"#f9f9f9", borderRadius:12, padding:"10px 14px", marginBottom:8 }}>
          <div style={{ fontSize:11, fontWeight:700, color:"#555", marginBottom:6 }}>📸 Photo tips</div>
          <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
            {["Good lighting — natural light works best","Front, back, and any damage or flaws","Include accessories and original packaging","Up to 4 photos · first one is the cover"].map((t,i)=>(
              <div key={i} style={{ display:"flex", gap:6, alignItems:"flex-start" }}>
                <span style={{ color:"#00b894", fontSize:10, marginTop:1 }}>✓</span>
                <span style={{ fontSize:11, color:"#888" }}>{t}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Compression + Cloudinary note */}
      {photos.length > 0 && (
        <div style={{ background:"#f0fff8", border:"1px solid #00b89422", borderRadius:10, padding:"8px 12px", marginBottom:8, display:"flex", gap:8, alignItems:"flex-start" }}>
          <span style={{ fontSize:14 }}>⚡</span>
          <div style={{ fontSize:10, color:"#00b894", fontWeight:600, lineHeight:1.4 }}>
            Photos compressed before upload · Max 500KB each
            <span style={{ display:"block", color:"#aaa", fontWeight:400, marginTop:2 }}>Dev: connect Cloudinary to store URLs instead of base64</span>
          </div>
        </div>
      )}

      <input
        ref={inputRef} type="file" accept="image/*" multiple
        style={{ display:"none" }}
        onChange={e => handleFiles(e.target.files)}
      />
    </div>
  );
}


// ─── PHOTO VIEWER MODAL ───────────────────────────────────────────────────────
function PhotoViewer({ photos, startIdx = 0, onClose }) {
  const [idx, setIdx] = useState(startIdx);
  if (!photos?.length) return null;
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.95)", zIndex:900, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center" }}>
      <button onClick={onClose} style={{ position:"absolute", top:20, right:20, background:"rgba(255,255,255,0.15)", border:"none", borderRadius:"50%", width:40, height:40, color:"#fff", fontSize:20, cursor:"pointer" }}>✕</button>
      <img src={photos[idx]} alt={`${idx + 1} of ${photos.length}`} style={{ maxWidth:"100%", maxHeight:"80vh", objectFit:"contain", borderRadius:12 }} />
      {/* Dots */}
      {photos.length > 1 && (
        <div style={{ display:"flex", gap:8, marginTop:20 }}>
          {photos.map((_, i) => (
            <div key={i} onClick={() => setIdx(i)} style={{ width:8, height:8, borderRadius:"50%", background:i===idx?"#fff":"rgba(255,255,255,0.35)", cursor:"pointer", transition:"background 0.2s" }} />
          ))}
        </div>
      )}
      {/* Prev / Next */}
      {photos.length > 1 && (
        <>
          <button onClick={()=>setIdx(i=>(i-1+photos.length)%photos.length)} style={{ position:"absolute", left:16, top:"50%", transform:"translateY(-50%)", background:"rgba(255,255,255,0.15)", border:"none", borderRadius:"50%", width:44, height:44, color:"#fff", fontSize:22, cursor:"pointer" }}>‹</button>
          <button onClick={()=>setIdx(i=>(i+1)%photos.length)} style={{ position:"absolute", right:16, top:"50%", transform:"translateY(-50%)", background:"rgba(255,255,255,0.15)", border:"none", borderRadius:"50%", width:44, height:44, color:"#fff", fontSize:22, cursor:"pointer" }}>›</button>
        </>
      )}
      <div style={{ marginTop:12, fontSize:12, color:"rgba(255,255,255,0.5)" }}>{idx+1} / {photos.length}</div>
    </div>
  );
}

// ─── ADD / EDIT CARD MODAL ────────────────────────────────────────────────────
function AddCardModal({ onSave, onClose, ownerId, initialCard = null }) {
  const isEdit = !!initialCard;
  const [form, setForm] = useState(() => {
    if (!initialCard) {
      return {
        name: "", brand: "Hasbro", line: "G.I. Joe", isNew: true, value: "",
        image: "🥷", photos: [], tags: "", description: "", videoUrl: "",
        wantsTrade: true, wantsBuy: false,
      };
    }
    return {
      name: initialCard.name || "",
      brand: initialCard.brand || "Hasbro",
      line: initialCard.line || "G.I. Joe",
      isNew: !!initialCard.isNew,
      value: String(initialCard.value ?? ""),
      image: initialCard.image || "🥷",
      photos: Array.isArray(initialCard.photos) ? [...initialCard.photos] : [],
      tags: (initialCard.tags || []).join(", "),
      description: initialCard.description || "",
      videoUrl: initialCard.videoUrl || "",
      wantsTrade: !!initialCard.wantsTrade,
      wantsBuy: !!initialCard.wantsBuy,
    };
  });
  const set = (k, v) => setForm((f) => {
    const updated = { ...f, [k]: v };
    if (k === "brand") updated.line = getLinesForBrand(v)[0] || "";
    return updated;
  });

  const submit = () => {
    if (!form.name || !form.value) return;
    const payload = {
      ...form,
      value: parseInt(form.value, 10),
      tags: form.tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean),
      videoUrl: (form.videoUrl || "").trim(),
      ownerId: isEdit ? initialCard.ownerId : ownerId,
      id: isEdit ? initialCard.id : "c" + Date.now(),
      listedAt: isEdit
        ? initialCard.listedAt
        : new Date().toISOString().split("T")[0],
    };
    onSave(payload, { isEdit });
    onClose();
  };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.5)", zIndex:500, display:"flex", alignItems:"flex-end", justifyContent:"center" }}>
      <div style={{ background:"#fff", borderRadius:"24px 24px 0 0", padding:"24px 20px 36px", width:"100%", maxWidth:430, maxHeight:"92vh", overflowY:"auto" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:20 }}>
          <div style={{ fontWeight:800, fontSize:18, color:"#2C3E50" }}>{isEdit ? "Edit listing" : "Add to Vault"}</div>
          <button type="button" onClick={onClose} style={{ background:"#E4EBF2", border:"none", borderRadius:"50%", width:32, height:32, fontSize:16, cursor:"pointer" }}>✕</button>
        </div>

        {/* Photo upload */}
        <div style={{ marginBottom:16 }}>
          <PhotoPicker photos={form.photos} onChange={p=>set("photos",p)} maxPhotos={4} />
        </div>

        {/* Emoji fallback if no photos */}
        {form.photos.length === 0 && (
          <div style={{ marginBottom:14 }}>
            <div style={{ fontSize:11, fontWeight:700, color:"#aaa", marginBottom:8 }}>OR CHOOSE AN EMOJI (if no photo)</div>
            <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>{FIGURE_EMOJIS.map(e=><div key={e} onClick={()=>set("image",e)} style={{ width:36, height:36, borderRadius:10, background:form.image===e?"#2C3E50":"#E4EBF2", display:"flex", alignItems:"center", justifyContent:"center", fontSize:20, cursor:"pointer" }}>{e}</div>)}</div>
          </div>
        )}

        <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
          <input value={form.name} onChange={e=>set("name",e.target.value)} placeholder="Figure name *" style={IS} />
          {/* Brand picker */}
          <div>
            <div style={{ fontSize:10,fontWeight:700,color:"#aaa",marginBottom:5,letterSpacing:0.8 }}>BRAND</div>
            <div style={{ display:"flex",gap:6,overflowX:"auto",paddingBottom:4 }}>
              {BRANDS.map(b=>(
                <button key={b.name} type="button" onClick={()=>set("brand",b.name)} style={{ flexShrink:0,background:form.brand===b.name?"#2C3E50":"#EEF2F7",border:"none",borderRadius:20,padding:"5px 13px",fontSize:11,fontWeight:700,color:form.brand===b.name?"#fff":"#888",cursor:"pointer",whiteSpace:"nowrap",transition:"all 0.15s" }}>
                  {b.name}
                </button>
              ))}
            </div>
          </div>
          {/* Custom figure details — shown when Custom brand selected */}
          {form.brand === "Custom" && (
            <div style={{ background:"#EAF1FA",borderRadius:12,padding:"12px 14px",display:"flex",gap:8,alignItems:"flex-start" }}>
              <span style={{ fontSize:18 }}>🎨</span>
              <div style={{ fontSize:11,color:"#3A7BD5",lineHeight:1.5,fontWeight:600 }}>
                Custom figures welcome! Use the description field to explain your build — base figure used, modifications, materials, paint work etc. Great photos are especially important for customs.
              </div>
            </div>
          )}
          {/* Line — filtered by brand */}
          <div>
            <div style={{ fontSize:10,fontWeight:700,color:"#aaa",marginBottom:5,letterSpacing:0.8 }}>TOY LINE</div>
            <select value={form.line} onChange={e=>set("line",e.target.value)} style={IS}>
              {getLinesForBrand(form.brand).map(l=><option key={l} value={l}>{l}</option>)}
            </select>
          </div>
          {/* Condition */}
          <div style={{ display:"flex", borderRadius:12, overflow:"hidden", border:"1.5px solid #DCE6F0" }}>
            <button type="button" onClick={()=>set("isNew",true)} style={{ flex:1, background:form.isNew?"#2C3E50":"#EEF2F7", border:"none", padding:"10px 6px", fontSize:12, fontWeight:800, color:form.isNew?"#fff":"#aaa", cursor:"pointer" }}>📦 Brand New</button>
            <button type="button" onClick={()=>set("isNew",false)} style={{ flex:1, background:!form.isNew?"#2C3E50":"#EEF2F7", border:"none", padding:"10px 6px", fontSize:12, fontWeight:800, color:!form.isNew?"#fff":"#aaa", cursor:"pointer" }}>🔓 Used</button>
          </div>
          <input value={form.value} onChange={e=>set("value",e.target.value)} placeholder="Value in $ *" type="number" style={IS} />
          {/* Seller payout preview */}
          {form.value && form.wantsBuy && (
            <div style={{ background:"#f0fff8",border:"1.5px solid #00b89433",borderRadius:12,padding:"10px 14px",display:"flex",justifyContent:"space-between",alignItems:"center" }}>
              <div>
                <div style={{ fontSize:11,fontWeight:700,color:"#00b894" }}>You receive after fees</div>
                <div style={{ fontSize:10,color:"#aaa",marginTop:2 }}>In Hand fee {(PLATFORM_FEE*100).toFixed(0)}% deducted on sale</div>
              </div>
              <div style={{ fontWeight:900,fontSize:18,color:"#00b894" }}>${fmt(parseFloat(form.value)*(1-PLATFORM_FEE))}</div>
            </div>
          )}
          {form.value && form.wantsTrade && (
            <div style={{ background:"#EAF1FA",border:"1.5px solid #3A7BD533",borderRadius:12,padding:"10px 14px",display:"flex",justifyContent:"space-between",alignItems:"center" }}>
              <div>
                <div style={{ fontSize:11,fontWeight:700,color:"#3A7BD5" }}>Trade fee per party</div>
                <div style={{ fontSize:10,color:"#aaa",marginTop:2 }}>Flat $2.00 each · shipping split equally</div>
              </div>
              <div style={{ fontWeight:900,fontSize:18,color:"#3A7BD5" }}>${fmt(TRADE_FEE)}</div>
            </div>
          )}
          <input value={form.tags} onChange={e=>set("tags",e.target.value)} placeholder="Tags (vintage, hasbro, …)" style={IS} />
          <textarea value={form.description||""} onChange={e=>set("description",e.target.value)} placeholder="Description — condition details, accessories included, any flaws… (optional)" rows={3} style={{...IS, resize:"none", lineHeight:1.5}} />
          <div>
            <div style={{ fontSize:10,fontWeight:700,color:"#aaa",marginBottom:5,letterSpacing:0.8 }}>SHORT VIDEO (OPTIONAL)</div>
            <input value={form.videoUrl} onChange={e=>set("videoUrl",e.target.value)} placeholder="YouTube, Vimeo, or direct .mp4 / .webm link" style={IS} />
            <div style={{ fontSize:10,color:"#bbb",marginTop:4 }}>Shown as a play button on your listing. Keep clips short.</div>
          </div>
          <div style={{ display:"flex", gap:10 }}>
            <label style={TS(form.wantsTrade)} onClick={()=>set("wantsTrade",!form.wantsTrade)}>⇄ Trade</label>
            <label style={TS(form.wantsBuy)} onClick={()=>set("wantsBuy",!form.wantsBuy)}>💰 For Sale</label>
          </div>
        </div>
        <Btn onClick={submit} style={{ background:"#2C3E50", color:"#fff", width:"100%", marginTop:16 }}>
          {isEdit ? "Save changes" : "Save Figure"}
        </Btn>
        {isEdit && (
          <button
            type="button"
            onClick={() => {
              if (!window.confirm("Remove this figure from your vault?")) return;
              onSave({ id: initialCard.id, _delete: true }, { isEdit: true, isDelete: true });
              onClose();
            }}
            style={{ width:"100%", marginTop:10, background:"#fff0f0", border:"none", borderRadius:12, padding:"12px", fontWeight:700, fontSize:13, color:"#ff6b6b", cursor:"pointer", fontFamily:UI_FONT }}
          >
            Remove from vault
          </button>
        )}
      </div>
    </div>
  );
}


function AddUserModal({ onSave, onClose }) {
  const [form, setForm] = useState({ username:"", avatar:"🦖", location:"", wishlist:"" });
  const set = (k,v) => setForm(f=>({...f,[k]:v}));
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.5)", zIndex:500, display:"flex", alignItems:"flex-end", justifyContent:"center" }}>
      <div style={{ background:"#fff", borderRadius:"24px 24px 0 0", padding:"24px 20px 36px", width:"100%", maxWidth:430 }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:20 }}>
          <div style={{ fontWeight:800, fontSize:18, color:"#2C3E50" }}>Add User</div>
          <button onClick={onClose} style={{ background:"#E4EBF2", border:"none", borderRadius:"50%", width:32, height:32, fontSize:16, cursor:"pointer" }}>✕</button>
        </div>
        <div style={{ marginBottom:14 }}>
          <div style={{ fontSize:11, fontWeight:700, color:"#aaa", marginBottom:8 }}>AVATAR</div>
          <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>{AVATARS.map(a=><div key={a} onClick={()=>set("avatar",a)} style={{ width:36, height:36, borderRadius:10, background:form.avatar===a?"#2C3E50":"#E4EBF2", display:"flex", alignItems:"center", justifyContent:"center", fontSize:20, cursor:"pointer" }}>{a}</div>)}</div>
        </div>
        <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
          <input value={form.username} onChange={e=>set("username",e.target.value)} placeholder="Username *" style={IS} />
          <input value={form.location} onChange={e=>set("location",e.target.value)} placeholder="Location" style={IS} />
          <input value={form.wishlist} onChange={e=>set("wishlist",e.target.value)} placeholder="Wishlist tags" style={IS} />
        </div>
        <Btn onClick={()=>{ if(!form.username) return; onSave({...form, id:"u"+Date.now(), rating:5.0, tradesCompleted:0, joined:new Date().toISOString().split("T")[0], wishlist:form.wishlist.split(",").map(t=>t.trim().toLowerCase()).filter(Boolean), walletBalance:0, paymentMethods:[]}); onClose(); }} style={{ background:"#2C3E50", color:"#fff", width:"100%", marginTop:16 }}>Create User</Btn>
      </div>
    </div>
  );
}

// ─── FIGURE IMAGE ─────────────────────────────────────────────────────────────
// Shows real photo if available, falls back to emoji; optional short video (YouTube / Vimeo / mp4)
function isHttpImageUrl(value) {
  if (!value || typeof value !== "string") return false;
  const v = value.trim();
  return /^https?:\/\//i.test(v) || v.startsWith("data:image") || /supabase\.co\/storage/i.test(v);
}

/** Tiny listing badge for Messages — never dump raw storage URLs as text. */
function ListingThumb({ src, size = 28, fallback = "📦", radius = 8, style = {} }) {
  if (isHttpImageUrl(src)) {
    return (
      <img
        src={src.trim()}
        alt=""
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          objectFit: "cover",
          flexShrink: 0,
          background: "#E4EBF2",
          ...style,
        }}
      />
    );
  }
  if (src && src.length <= 4) {
    return <span style={{ fontSize: Math.max(14, size * 0.65), lineHeight: 1, flexShrink: 0, ...style }}>{src}</span>;
  }
  return <span style={{ fontSize: Math.max(12, size * 0.5), lineHeight: 1, flexShrink: 0, ...style }}>{fallback}</span>;
}

function messagePreviewLabel(text) {
  if (!text) return "";
  if (isHttpImageUrl(text)) return "📷 Photo";
  return text;
}

function FigureImage({ card, size=62, borderRadius=16, onClick, onVideoOpen, style={} }) {
  const { light } = lc(card.line);
  const hasPhotos = card.photos?.length > 0;
  const videoEmb = card.videoUrl ? getListingVideoEmbed(card.videoUrl) : null;
  return (
    <div onClick={onClick} style={{ width:size, height:size, borderRadius, background:light, flexShrink:0, overflow:"hidden", cursor:onClick?"pointer":"default", position:"relative", ...style }}>
      {hasPhotos
        ? <img src={card.photos[0]} alt={card.name} style={{ width:"100%", height:"100%", objectFit:"cover" }} />
        : <div className="inhand-figure-fallback">{figureInitials(card.name)}</div>
      }
      {hasPhotos && card.photos.length > 1 && (
        <div style={{ position:"absolute", bottom:4, right:4, background:"rgba(0,0,0,0.6)", borderRadius:6, fontSize:9, color:"#fff", padding:"1px 5px", fontWeight:700 }}>+{card.photos.length-1}</div>
      )}
      {videoEmb && (
        <button
          type="button"
          aria-label="Play short listing video"
          onClick={(e) => { e.stopPropagation(); onVideoOpen?.(); }}
          style={{ position:"absolute", top:4, left:4, width:26, height:26, borderRadius:"50%", border:"none", background:"rgba(0,0,0,0.68)", color:"#fff", fontSize:10, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", paddingLeft:2, boxShadow:"0 2px 8px rgba(0,0,0,0.25)" }}
        >
          ▶
        </button>
      )}
    </div>
  );
}

// ─── SWIPE CARD ───────────────────────────────────────────────────────────────
function SwipeCard({ card, owner, matchScore, onSwipe, isTop, stackIndex, onOpenVideo }) {
  const [drag, setDrag] = useState({ x:0, y:0, dragging:false }); const [decision, setDecision] = useState(null); const startRef = useRef(null);
  const hs = (x,y) => { startRef.current={x,y}; setDrag(d=>({...d,dragging:true})); };
  const hm = (x,y) => { if(!drag.dragging||!startRef.current) return; const dx=x-startRef.current.x,dy=y-startRef.current.y; setDrag({x:dx,y:dy,dragging:true}); setDecision(dx>60?"yes":dx<-60?"no":null); };
  const he = () => { if(!drag.dragging) return; if(drag.x>100){onSwipe("yes");return;} if(drag.x<-100){onSwipe("no");return;} setDrag({x:0,y:0,dragging:false}); setDecision(null); startRef.current=null; };
  const {from,to} = lc(card.line); const sc = matchScore>=85?"#00b894":matchScore>=70?"#f9ca24":"#4A90D9";
  return (
    <div onMouseDown={isTop?e=>hs(e.clientX,e.clientY):undefined} onMouseMove={isTop&&drag.dragging?e=>hm(e.clientX,e.clientY):undefined} onMouseUp={isTop?he:undefined} onMouseLeave={isTop&&drag.dragging?he:undefined} onTouchStart={isTop?e=>hs(e.touches[0].clientX,e.touches[0].clientY):undefined} onTouchMove={isTop?e=>{e.preventDefault();hm(e.touches[0].clientX,e.touches[0].clientY);}:undefined} onTouchEnd={isTop?he:undefined}
      style={{ position:"absolute", width:"100%", transform:isTop?`translate(${drag.x}px,${drag.y*.25}px) rotate(${drag.x/18}deg)`:`translateY(${stackIndex*10}px) scale(${Math.max(.88,1-stackIndex*.045)})`, transition:drag.dragging?"none":"transform 0.35s cubic-bezier(.25,.8,.25,1)", cursor:isTop?(drag.dragging?"grabbing":"grab"):"default", userSelect:"none", zIndex:10-stackIndex, opacity:isTop?1:Math.max(0,1-stackIndex*.12) }}>
      <div style={{ background:`linear-gradient(155deg,${from},${to})`, borderRadius:26, overflow:"hidden", boxShadow:isTop?"0 20px 60px rgba(0,0,0,0.18)":"0 8px 24px rgba(0,0,0,0.1)", minHeight:460, position:"relative" }}>
        {isTop&&decision==="yes"&&<div style={{ position:"absolute",inset:0,background:"rgba(0,184,148,0.22)",borderRadius:26,zIndex:10,display:"flex",alignItems:"center",justifyContent:"center",border:"4px solid #00b894" }}><div style={{ fontWeight:900,fontSize:54,color:"#00b894",transform:"rotate(-12deg)" }}>TRADE!</div></div>}
        {isTop&&decision==="no"&&<div style={{ position:"absolute",inset:0,background:"rgba(253,121,168,0.22)",borderRadius:26,zIndex:10,display:"flex",alignItems:"center",justifyContent:"center",border:"4px solid #4A90D9" }}><div style={{ fontWeight:900,fontSize:54,color:"#4A90D9",transform:"rotate(12deg)" }}>PASS</div></div>}
        {card.photos?.length > 0 ? (
          <div style={{ height:220, overflow:"hidden", position:"relative" }}>
            <img src={card.photos[0]} alt={card.name} style={{ width:"100%", height:"100%", objectFit:"cover" }} />
            {card.photos.length > 1 && <div style={{ position:"absolute", bottom:10, left:"50%", transform:"translateX(-50%)", display:"flex", gap:5 }}>{card.photos.map((_,i)=><div key={i} style={{ width:6,height:6,borderRadius:"50%",background:i===0?"#fff":"rgba(255,255,255,0.5)" }} />)}</div>}
            <div style={{ position:"absolute", bottom:0, left:0, right:0, height:60, background:"linear-gradient(transparent,rgba(0,0,0,0.3))" }} />
            <div style={{ position:"absolute", top:10, left:"50%", transform:"translateX(-50%)", background:"rgba(255,255,255,0.2)", borderRadius:10, padding:"3px 12px", fontSize:10, color:"#fff", fontWeight:700, letterSpacing:1.2, backdropFilter:"blur(8px)" }}>{card.line.toUpperCase()}</div>
            {isTop && getListingVideoEmbed(card.videoUrl) && (
              <button
                type="button"
                aria-label="Play listing video"
                onClick={(e) => { e.stopPropagation(); onOpenVideo?.(); }}
                style={{ position:"absolute", bottom:12, right:12, width:44, height:44, borderRadius:"50%", border:"none", background:"rgba(0,0,0,0.55)", color:"#fff", fontSize:18, cursor:"pointer", boxShadow:"0 4px 16px rgba(0,0,0,0.35)" }}
              >
                ▶
              </button>
            )}
          </div>
        ) : (
          <div style={{ padding:"32px 24px 16px", textAlign:"center", position:"relative" }}><div style={{ fontSize:100,lineHeight:1,filter:"drop-shadow(0 8px 24px rgba(0,0,0,0.2))",marginBottom:10 }}>{card.image}</div><div style={{ background:"rgba(255,255,255,0.2)",borderRadius:10,display:"inline-block",padding:"3px 12px",fontSize:10,color:"#fff",fontWeight:700,letterSpacing:1.2 }}>{card.line.toUpperCase()}</div>
            {isTop && getListingVideoEmbed(card.videoUrl) && (
              <button type="button" aria-label="Play listing video" onClick={(e) => { e.stopPropagation(); onOpenVideo?.(); }} style={{ position:"absolute", bottom:16, right:16, width:44, height:44, borderRadius:"50%", border:"none", background:"rgba(0,0,0,0.55)", color:"#fff", fontSize:18, cursor:"pointer" }}>▶</button>
            )}
          </div>
        )}
        <div style={{ background:"rgba(255,255,255,0.96)", borderRadius:"20px 20px 26px 26px", padding:"18px 20px 24px" }}>
          <div style={{ display:"flex",alignItems:"flex-start",justifyContent:"space-between",marginBottom:12 }}>
            <div><div style={{ fontWeight:800,fontSize:19,color:"#2C3E50",lineHeight:1.15 }}>{card.name}</div><div style={{ fontSize:12,color:"#aaa",marginTop:3 }}><span style={{ fontWeight:700,color:"#555" }}>{condLabel(card.isNew)}</span> · <span style={{ fontWeight:800,color:from }}>${card.value}</span></div>
            {card.description && <div style={{ fontSize:12,color:"#666",marginTop:5,lineHeight:1.4 }}>{card.description}</div>}
            <div style={{ marginTop:5 }}><MarketBadge name={card.name} value={card.value} isNew={card.isNew} /></div>
            </div>
            <div style={{ textAlign:"center" }}><div style={{ width:48,height:48,borderRadius:"50%",background:`conic-gradient(${sc} ${matchScore*3.6}deg,#E4EBF2 0)`,display:"flex",alignItems:"center",justifyContent:"center",boxShadow:`0 0 0 3px #fff,0 0 0 4px ${sc}33` }}><div style={{ width:36,height:36,borderRadius:"50%",background:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontWeight:800,fontSize:13,color:sc }}>{matchScore}</div></div><div style={{ fontSize:8,fontWeight:700,color:sc,marginTop:3,letterSpacing:.5 }}>MATCH</div></div>
          </div>
          <div style={{ display:"flex",gap:5,flexWrap:"wrap",marginBottom:card.photos?.length>1?8:12 }}>{card.tags.map(t=><span key={t} style={{ fontSize:10,background:`${from}15`,color:from,borderRadius:20,padding:"2px 9px",fontWeight:700 }}>#{t}</span>)}</div>
          {card.photos?.length > 1 && (
            <div style={{ display:"flex",gap:6,marginBottom:12,overflowX:"auto" }}>
              {card.photos.map((p,i)=>(
                <div key={i} style={{ width:48,height:48,borderRadius:10,overflow:"hidden",flexShrink:0,border:i===0?"2px solid #2C3E50":"2px solid transparent" }}>
                  <img src={p} alt={`${i + 1}`} style={{ width:"100%",height:"100%",objectFit:"cover" }} />
                </div>
              ))}
            </div>
          )}
          <div style={{ display:"flex",alignItems:"center",gap:10,background:"#f7f7ff",borderRadius:12,padding:"9px 12px" }}>
            <span style={{ fontSize:24 }}>{owner.avatar}</span>
            <div style={{ minWidth:0 }}>
              <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
                <span style={{ fontWeight:800,fontSize:12,color:"#2C3E50" }}>{owner.username}</span>
                {owner.verified && <VerifiedInHandBadge compact />}
              </div>
              <div style={{ fontSize:10,color:"#bbb" }}>⭐ {owner.rating} · {owner.tradesCompleted} trades · {owner.location}</div>
            </div>
            <div style={{ marginLeft:"auto",display:"flex",gap:5 }}>{card.wantsTrade&&<span style={{ fontSize:9,background:"#e8fff6",color:"#00b894",borderRadius:6,padding:"2px 7px",fontWeight:700 }}>TRADE</span>}{card.wantsBuy&&<span style={{ fontSize:9,background:"#fff8e6",color:"#f9ca24",borderRadius:6,padding:"2px 7px",fontWeight:700 }}>BUY</span>}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── LABEL GENERATION MODAL ───────────────────────────────────────────────────
function LabelModal({ shipment, rate, seller, buyer, sellerAddresses, onGenerate, onClose }) {
  const [step, setStep] = useState("details");
  const [showPackagingGuide, setShowPackagingGuide] = useState(false);
  const defaultAddr = sellerAddresses?.find(a=>a.isDefault) || sellerAddresses?.[0] || null;
  const [selectedAddrId, setSelectedAddrId] = useState(defaultAddr?.id || null);
  const [fromAddr, setFromAddr] = useState({
    name:   defaultAddr?.name   || seller?.username || "",
    street: defaultAddr?.street || "",
    city:   defaultAddr?.city   || seller?.location?.split(",")[0]?.trim() || "",
    state:  defaultAddr?.state  || seller?.location?.split(",")[1]?.trim() || "",
    zip:    defaultAddr?.zip    || "",
    phone:  defaultAddr?.phone  || "",
  });
  const savedBuyerAddr = shipment?.shipTo || buyer?.addresses?.find((a) => a.isDefault) || buyer?.addresses?.[0] || null;
  const [toAddrForm, setToAddrForm] = useState({
    name:   savedBuyerAddr?.name   || buyer?.username || "",
    street: savedBuyerAddr?.street || "",
    city:   savedBuyerAddr?.city   || "",
    state:  savedBuyerAddr?.state  || "",
    zip:    savedBuyerAddr?.zip    || "",
    phone:  savedBuyerAddr?.phone  || "",
  });
  const [generatedTN, setGeneratedTN] = useState("");
  const [labelUrl, setLabelUrl] = useState("");
  const [generateError, setGenerateError] = useState("");
  const buyerAddressReady = !!(
    toAddrForm.street?.trim() && toAddrForm.city?.trim() && toAddrForm.state?.trim() && toAddrForm.zip?.trim()
  );
  const shipToLine = buyerAddressReady
    ? `${toAddrForm.street}, ${toAddrForm.city}, ${toAddrForm.state} ${toAddrForm.zip}`
    : "";
  const setF = (k, v) => setFromAddr(a => ({...a, [k]: v}));
  const setTo = (k, v) => setToAddrForm((a) => ({ ...a, [k]: v }));

  const pickSavedAddr = (addr) => {
    setSelectedAddrId(addr.id);
    setFromAddr({ name:addr.name, street:addr.street, city:addr.city, state:addr.state, zip:addr.zip, phone:addr.phone || "" });
  };

  const fromPhoneOk = String(fromAddr.phone || "").replace(/\D/g, "").length >= 10;
  const fromReady = !!(fromAddr.name?.trim() && fromAddr.street?.trim() && fromAddr.city?.trim() && fromAddr.state?.trim() && fromAddr.zip?.trim() && fromPhoneOk);

  const goConfirm = () => {
    setGenerateError("");
    if (!fromReady) {
      setGenerateError("Enter your full return address including a phone number (USPS requires it).");
      return;
    }
    if (!buyerAddressReady) {
      setGenerateError("Enter the recipient’s full US shipping address before continuing.");
      return;
    }
    setStep("confirm");
  };

  const handleGenerate = async () => {
    setGenerateError("");
    if (!fromReady) {
      setGenerateError("Complete your return address first.");
      setStep("details");
      return;
    }
    if (!buyerAddressReady) {
      setGenerateError("Recipient address is required to buy a USPS label.");
      setStep("details");
      return;
    }
    setStep("generating");
    try {
      if (supabase) {
        let sellerEmail = "";
        try {
          const { data: sess } = await supabase.auth.getSession();
          sellerEmail = sess?.session?.user?.email || "";
        } catch {
          /* ignore */
        }
        const phoneDigits = String(fromAddr.phone || "").replace(/\D/g, "");
        const sellerPhone =
          phoneDigits.length === 11 && phoneDigits.startsWith("1")
            ? phoneDigits.slice(1)
            : phoneDigits.slice(-10);
        const result = await createShippingLabel({
          shipmentId: shipment.id,
          fromAddress: {
            ...fromAddr,
            email: fromAddr.email || sellerEmail || undefined,
            phone: sellerPhone,
          },
          toAddress: {
            ...toAddrForm,
            email: toAddrForm.email || buyer?.email || undefined,
            phone: toAddrForm.phone || undefined,
          },
        });
        setGeneratedTN(result.trackingNumber || "");
        setLabelUrl(result.labelUrl || "");
        setStep("done");
        return;
      }
      setTimeout(() => {
        const tn = "9400111899" + Math.floor(Math.random() * 9000000000000 + 1000000000000);
        setGeneratedTN(tn);
        setStep("done");
      }, 1500);
    } catch (err) {
      setStep("confirm");
      setGenerateError(err?.message || "Could not generate label");
    }
  };

  const uspsRedUrl = `https://tools.usps.com/go/TrackConfirmAction?tLabels=${generatedTN}`;

  return (
    <>
    {showPackagingGuide && (
      <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.75)",zIndex:900,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
        <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 44px",width:"100%",maxWidth:430,maxHeight:"85vh",overflowY:"auto" }}>
          <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:18 }}>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>📦 Packaging Guidelines</div>
            <button onClick={()=>setShowPackagingGuide(false)} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
          </div>
          {shipment?.figureValue > 100 && (
            <div style={{ background:"#f0fff8",border:"2px solid #00b894",borderRadius:14,padding:"12px 14px",marginBottom:16,display:"flex",gap:8 }}>
              <span style={{ fontSize:18 }}>🛡️</span>
              <div>
                <div style={{ fontWeight:700,fontSize:12,color:"#00b894" }}>USPS Insurance included on this shipment</div>
                <div style={{ fontSize:11,color:"#555",marginTop:2 }}>Keep your receipt and photos of the packaged item. You'll need them for any damage claim.</div>
              </div>
            </div>
          )}
          {[
            { icon:"📸", title:"Photograph before packing",   tip:"Take clear photos of the figure and open box before sealing. These are your evidence if damage occurs." },
            { icon:"🫧", title:"Wrap in bubble wrap first",   tip:"At least 2 layers of bubble wrap. For carded figures wrap the entire card. For boxed items wrap the box itself." },
            { icon:"📦", title:"Double box high-value items", tip:"For figures over $150 put the wrapped item in a smaller box then place inside the shipping box with packing peanuts." },
            { icon:"📰", title:"No newspaper padding",        tip:"Newspaper ink transfers and stains figures. Use bubble wrap, foam, or packing peanuts only." },
            { icon:"🧲", title:"Bag loose accessories",       tip:"Put accessories in a zip-lock bag and tape it securely to the figure. Never let small parts rattle loose." },
            { icon:"📮", title:"Seal all edges",              tip:"Tape every seam with packing tape. The box should not flex or open under pressure." },
            { icon:"🏷️", title:"Waterproof your label",       tip:"Cover the label with clear tape. Put a second label inside the box in case the exterior one falls off." },
          ].map((item,i)=>(
            <div key={i} style={{ display:"flex",gap:12,marginBottom:14,paddingBottom:14,borderBottom:i<6?"1px solid #f5f5f5":"none" }}>
              <div style={{ fontSize:22,flexShrink:0,width:28,textAlign:"center" }}>{item.icon}</div>
              <div>
                <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50",marginBottom:3 }}>{item.title}</div>
                <div style={{ fontSize:11,color:"#888",lineHeight:1.5 }}>{item.tip}</div>
              </div>
            </div>
          ))}
          <Btn onClick={()=>setShowPackagingGuide(false)} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Got it — ready to ship ✓</Btn>
        </div>
      </div>
    )}
    <div className="inhand-sheet-backdrop" style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:800,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div className="inhand-sheet" style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 40px",width:"100%",maxWidth:430,maxHeight:"90vh",overflowY:"auto" }}>

        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20 }}>
          <div>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>
              {step==="done" ? "🏷️ Label Ready!" : "🏷️ Generate Shipping Label"}
            </div>
            <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>Powered by Shippo + USPS</div>
          </div>
          <button onClick={onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
        </div>

        {step==="details" && (
          <>
            <div style={{ background:"#f9f9f9",borderRadius:16,padding:"14px",marginBottom:16 }}>
              <div style={{ fontWeight:700,fontSize:12,color:"#aaa",marginBottom:10,letterSpacing:0.8 }}>SHIPMENT SUMMARY</div>
              <div style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
                <span style={{ fontSize:13,color:"#555" }}>Item</span>
                <span style={{ fontSize:13,fontWeight:700,color:"#2C3E50" }}>{shipment.figureName}</span>
              </div>
              <div style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
                <span style={{ fontSize:13,color:"#555" }}>Service</span>
                <span style={{ fontSize:13,fontWeight:700,color:"#2C3E50" }}>USPS Ground Advantage</span>
              </div>
              <div style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
                <span style={{ fontSize:13,color:"#555" }}>Box</span>
                <span style={{ fontSize:13,fontWeight:700,color:"#2C3E50" }}>{rate?.label}</span>
              </div>
              <div style={{ display:"flex",justifyContent:"space-between",borderTop:"1px solid #ebebeb",paddingTop:8,marginTop:4 }}>
                <span style={{ fontSize:13,fontWeight:700,color:"#2C3E50" }}>Label cost</span>
                <span style={{ fontSize:14,fontWeight:900,color:"#00b894" }}>${Number(rate?.price || 0).toFixed(2)}</span>
              </div>
            </div>

            <div style={{ background:buyerAddressReady?"#f0fff8":"#fff8e6",border:`1.5px solid ${buyerAddressReady?"#00b89433":"#f9ca24"}`,borderRadius:14,padding:"12px 14px",marginBottom:16 }}>
              <div style={{ fontWeight:700,fontSize:11,color:buyerAddressReady?"#00b894":"#f0932b",marginBottom:8,letterSpacing:0.8 }}>SHIPPING TO</div>
              <div style={{ display:"flex",flexDirection:"column",gap:8 }}>
                <input value={toAddrForm.name} onChange={e=>setTo("name",e.target.value)} placeholder="Recipient name *" style={IS} />
                <input value={toAddrForm.street} onChange={e=>setTo("street",e.target.value)} placeholder="Street address *" style={IS} />
                <div style={{ display:"grid",gridTemplateColumns:"2fr 1fr 1fr",gap:8 }}>
                  <input value={toAddrForm.city} onChange={e=>setTo("city",e.target.value)} placeholder="City *" style={IS} />
                  <input value={toAddrForm.state} onChange={e=>setTo("state",e.target.value.toUpperCase())} placeholder="ST *" maxLength={2} style={IS} />
                  <input value={toAddrForm.zip} onChange={e=>setTo("zip",e.target.value)} placeholder="ZIP *" maxLength={10} style={IS} />
                </div>
              </div>
              {!buyerAddressReady && (
                <div style={{ fontSize:10,color:"#f0932b",marginTop:8,fontWeight:600 }}>
                  Recipient address is required. Ask them for it, or have them save one under Account → Shipping Addresses.
                </div>
              )}
            </div>

            {sellerAddresses?.length > 0 && (
              <div style={{ marginBottom:14 }}>
                <div style={{ fontSize:11,fontWeight:700,color:"#aaa",marginBottom:8,letterSpacing:0.8 }}>USE SAVED RETURN ADDRESS</div>
                <div style={{ display:"flex",gap:8 }}>
                  {sellerAddresses.map(addr => (
                    <div key={addr.id} onClick={()=>pickSavedAddr(addr)} style={{ flex:1,background:selectedAddrId===addr.id?"#2C3E50":"#EEF2F7",borderRadius:14,padding:"10px 12px",cursor:"pointer",border:`2px solid ${selectedAddrId===addr.id?"#2C3E50":"transparent"}`,transition:"all 0.15s" }}>
                      <div style={{ fontSize:16,marginBottom:4 }}>{addr.label==="Home"?"🏠":addr.label==="Work"?"🏢":addr.label==="Storage"?"📦":"📍"}</div>
                      <div style={{ fontWeight:800,fontSize:12,color:selectedAddrId===addr.id?"#fff":"#2C3E50" }}>{addr.label}</div>
                      <div style={{ fontSize:10,color:selectedAddrId===addr.id?"rgba(255,255,255,0.6)":"#aaa",marginTop:2,lineHeight:1.3 }}>{addr.street}<br/>{addr.city}, {addr.state}</div>
                      {addr.isDefault && <div style={{ fontSize:8,background:selectedAddrId===addr.id?"rgba(255,255,255,0.2)":"#e8fff6",color:selectedAddrId===addr.id?"#fff":"#00b894",borderRadius:4,padding:"1px 6px",marginTop:4,display:"inline-block",fontWeight:700 }}>DEFAULT</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ fontWeight:700,fontSize:11,color:"#aaa",marginBottom:8,letterSpacing:0.8 }}>{sellerAddresses?.length>0?"OR ENTER RETURN ADDRESS":"YOUR RETURN ADDRESS"}</div>
            <div style={{ display:"flex",flexDirection:"column",gap:8,marginBottom:20 }}>
              <input value={fromAddr.name} onChange={e=>setF("name",e.target.value)} placeholder="Full name *" style={IS} />
              <input value={fromAddr.street} onChange={e=>setF("street",e.target.value)} placeholder="Street address *" style={IS} />
              <div style={{ display:"grid",gridTemplateColumns:"2fr 1fr 1fr",gap:8 }}>
                <input value={fromAddr.city} onChange={e=>setF("city",e.target.value)} placeholder="City *" style={IS} />
                <input value={fromAddr.state} onChange={e=>setF("state",e.target.value.toUpperCase())} placeholder="State *" maxLength={2} style={IS} />
                <input value={fromAddr.zip} onChange={e=>setF("zip",e.target.value)} placeholder="ZIP *" maxLength={5} style={IS} />
              </div>
              <input value={fromAddr.phone || ""} onChange={e=>setF("phone",e.target.value)} placeholder="Phone * (required by USPS)" inputMode="tel" style={IS} />
            </div>

            <div style={{ background:"#EAF1FA",borderRadius:14,padding:"12px 14px",marginBottom:16,display:"flex",gap:10 }}>
              <span style={{ fontSize:20 }}>⚡</span>
              <div>
                <div style={{ fontWeight:700,fontSize:12,color:"#3A7BD5" }}>Shippo labels</div>
                <div style={{ fontSize:11,color:"#888",marginTop:2 }}>In Hand purchases the USPS label through Shippo. Enter both addresses fully or the button will explain what’s missing.</div>
              </div>
            </div>

            {generateError && (
              <div style={{ background:"#fff0f0",borderRadius:12,padding:"12px 14px",marginBottom:12,fontSize:12,color:"#ff6b6b",fontWeight:600 }}>
                {generateError}
              </div>
            )}

            <Btn onClick={goConfirm} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Review & Generate Label →</Btn>
          </>
        )}

        {step==="confirm" && (
          <>
            <div style={{ background:"#f9f9f9",borderRadius:16,padding:"16px",marginBottom:16 }}>
              <div style={{ fontWeight:700,fontSize:12,color:"#aaa",marginBottom:12,letterSpacing:0.8 }}>CONFIRM DETAILS</div>
              {[
                ["From", `${fromAddr.name}, ${fromAddr.street}, ${fromAddr.city} ${fromAddr.state} ${fromAddr.zip}`],
                ["To",   `${toAddrForm.name || buyer?.username || "Recipient"}, ${shipToLine}`],
                ["Service", "USPS Ground Advantage"],
                ["Package", rate?.label],
                ["Label cost", `$${Number(rate?.price || 0).toFixed(2)} (from escrow)`],
              ].map(([l,v]) => (
                <div key={l} style={{ display:"flex",justifyContent:"space-between",marginBottom:10,gap:12 }}>
                  <span style={{ fontSize:12,color:"#aaa",flexShrink:0 }}>{l}</span>
                  <span style={{ fontSize:12,fontWeight:700,color:"#2C3E50",textAlign:"right" }}>{v}</span>
                </div>
              ))}
            </div>
            {generateError && (
              <div style={{ background:"#fff0f0",borderRadius:12,padding:"12px 14px",marginBottom:12,fontSize:12,color:"#ff6b6b",fontWeight:600 }}>
                {generateError}
              </div>
            )}
            <div style={{ background:"#fff8e6",borderRadius:12,padding:"12px 14px",marginBottom:12,fontSize:12,color:"#f0932b",fontWeight:600 }}>
              ⚠️ Once generated, the label cost is non-refundable. Make sure the item is packaged and ready to ship.
            </div>
            <div onClick={()=>setShowPackagingGuide(true)} style={{ background:"#EAF1FA",borderRadius:12,padding:"10px 14px",marginBottom:16,display:"flex",alignItems:"center",gap:8,cursor:"pointer" }}>
              <span style={{ fontSize:18 }}>📦</span>
              <div style={{ flex:1 }}>
                <div style={{ fontWeight:700,fontSize:12,color:"#3A7BD5" }}>Packaging Guidelines</div>
                <div style={{ fontSize:11,color:"#888" }}>Tap to review before you ship — items over $100 include USPS insurance</div>
              </div>
              <span style={{ fontSize:14,color:"#3A7BD5" }}>›</span>
            </div>
            <div style={{ display:"flex",gap:8 }}>
              <button onClick={()=>setStep("details")} style={{ flex:1,background:"#EEF2F7",border:"none",borderRadius:12,padding:"12px",fontWeight:700,fontSize:13,color:"#555",cursor:"pointer" }}>← Back</button>
              <Btn onClick={handleGenerate} style={{ flex:2,background:"linear-gradient(135deg,#2C3E50,#2d3561)",color:"#fff" }}>Generate Label ✓</Btn>
            </div>
          </>
        )}

        {step==="generating" && (
          <div style={{ textAlign:"center",padding:"40px 0" }}>
            <div style={{ fontSize:52,marginBottom:16 }}>📡</div>
            <div style={{ fontWeight:800,fontSize:16,color:"#2C3E50",marginBottom:8 }}>Contacting Shippo…</div>
            <div style={{ fontSize:12,color:"#aaa",marginBottom:24 }}>Generating your USPS Ground Advantage label</div>
            <div style={{ display:"flex",justifyContent:"center",gap:6 }}>
              {[0,1,2].map(i=><div key={i} style={{ width:8,height:8,borderRadius:"50%",background:"#3A7BD5",animation:`pulse 1.2s ease-in-out ${i*0.2}s infinite` }} />)}
            </div>
            <style>{`@keyframes pulse{0%,100%{opacity:0.3;transform:scale(0.8)}50%{opacity:1;transform:scale(1.2)}}`}</style>
          </div>
        )}

        {step==="done" && (
          <>
            <div style={{ textAlign:"center",marginBottom:20 }}>
              <div style={{ fontSize:52,marginBottom:12 }}>✅</div>
              <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50",marginBottom:4 }}>Label Generated!</div>
              <div style={{ fontSize:12,color:"#aaa" }}>Your prepaid USPS label is ready</div>
            </div>

            <div style={{ background:"#fff",border:"2px dashed #2C3E50",borderRadius:16,padding:"16px",marginBottom:16,fontFamily:"monospace" }}>
              <div style={{ display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:12 }}>
                <div>
                  <div style={{ fontWeight:900,fontSize:13,color:"#2C3E50" }}>USPS GROUND ADVANTAGE</div>
                  <div style={{ fontSize:10,color:"#aaa",marginTop:2 }}>Prepaid · {rate?.label}</div>
                </div>
                <div style={{ fontSize:28 }}>📮</div>
              </div>
              <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12 }}>
                <div>
                  <div style={{ fontSize:9,color:"#aaa",fontWeight:700,letterSpacing:1 }}>FROM</div>
                  <div style={{ fontSize:11,color:"#2C3E50",marginTop:3,lineHeight:1.4 }}>{fromAddr.name}<br/>{fromAddr.street}<br/>{fromAddr.city}, {fromAddr.state} {fromAddr.zip}</div>
                </div>
                <div>
                  <div style={{ fontSize:9,color:"#aaa",fontWeight:700,letterSpacing:1 }}>TO</div>
                  <div style={{ fontSize:11,color:"#2C3E50",marginTop:3,lineHeight:1.4 }}>{toAddrForm.name || buyer?.username}<br/>{toAddrForm.street}<br/>{toAddrForm.city}, {toAddrForm.state} {toAddrForm.zip}</div>
                </div>
              </div>
              <div style={{ background:"#2C3E50",borderRadius:8,padding:"10px",textAlign:"center" }}>
                <div style={{ fontSize:9,color:"rgba(255,255,255,0.5)",letterSpacing:1 }}>TRACKING</div>
                <div style={{ fontSize:13,color:"#fff",fontWeight:700,marginTop:4,letterSpacing:1 }}>{generatedTN}</div>
              </div>
            </div>

            {labelUrl ? (
              <a href={labelUrl} target="_blank" rel="noreferrer" style={{ display:"block", background:"#2C3E50", color:"#fff", textAlign:"center", borderRadius:12, padding:"12px", fontWeight:800, fontSize:14, textDecoration:"none", marginBottom:10 }}>
                Open / Print Label PDF
              </a>
            ) : null}

            <div style={{ display:"flex",gap:8,marginBottom:16 }}>
              <button onClick={()=>{ navigator.clipboard?.writeText(generatedTN); }} style={{ flex:1,background:"#EEF2F7",border:"none",borderRadius:12,padding:"12px",fontWeight:700,fontSize:13,color:"#555",cursor:"pointer" }}>
                Copy Tracking
              </button>
              <a href={uspsRedUrl} target="_blank" rel="noreferrer" style={{ flex:1,background:"#EAF1FA",borderRadius:12,padding:"12px",fontWeight:700,fontSize:13,color:"#3A7BD5",textAlign:"center",textDecoration:"none" }}>
                Track on USPS
              </a>
            </div>

            <div style={{ background:"#f0fff8",border:"1.5px solid #00b89433",borderRadius:14,padding:"14px",marginBottom:20 }}>
              <div style={{ fontWeight:700,fontSize:12,color:"#00b894",marginBottom:8 }}>📦 Next Steps</div>
              {[
                "Pack the figure securely with bubble wrap",
                "Attach the printed label to the outside of the box",
                "Drop off at any USPS location or schedule a free pickup at usps.com",
                "Tracking updates automatically — buyer gets notified",
              ].map((stepItem,i) => (
                <div key={i} style={{ display:"flex",gap:8,marginBottom:6,alignItems:"flex-start" }}>
                  <div style={{ width:18,height:18,borderRadius:"50%",background:"#00b894",display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,color:"#fff",fontWeight:800,flexShrink:0,marginTop:1 }}>{i+1}</div>
                  <div style={{ fontSize:12,color:"#555" }}>{stepItem}</div>
                </div>
              ))}
            </div>

            <Btn onClick={()=>{ onGenerate(generatedTN, { labelUrl, carrier: "USPS" }); onClose(); }} style={{ background:"#00b894",color:"#fff",width:"100%" }}>
              Done — I've Shipped It ✓
            </Btn>
          </>
        )}
      </div>
    </div>
    </>
  );
}

function AddressModal({ addresses, onSave, onClose }) {
  const [list, setList] = useState(addresses || []);
  const [editing, setEditing] = useState(null); // null | "new" | address id
  const [form, setForm] = useState({ label:"Home", name:"", street:"", city:"", state:"", zip:"", phone:"" });
  const setF = (k, v) => setForm(f => ({...f, [k]: v}));

  const openNew = () => {
    setForm({ label:"Home", name:"", street:"", city:"", state:"", zip:"", phone:"" });
    setEditing("new");
  };
  const openEdit = (addr) => {
    setForm({ label:addr.label, name:addr.name, street:addr.street, city:addr.city, state:addr.state, zip:addr.zip, phone:addr.phone || "" });
    setEditing(addr.id);
  };
  const saveForm = () => {
    if (!form.name || !form.street || !form.zip) return;
    const phoneDigits = String(form.phone || "").replace(/\D/g, "");
    if (phoneDigits.length < 10) {
      alert("Phone number is required for USPS shipping labels (10 digits).");
      return;
    }
    const cleaned = { ...form, phone: phoneDigits.length === 11 && phoneDigits.startsWith("1") ? phoneDigits.slice(1) : phoneDigits.slice(-10) };
    if (editing === "new") {
      const newAddr = { ...cleaned, id:"a"+Date.now(), isDefault: list.length === 0 };
      if (list.length >= 2) { alert("Maximum 2 addresses allowed."); return; }
      setList(l => [...l, newAddr]);
    } else {
      setList(l => l.map(a => a.id === editing ? {...a, ...cleaned} : a));
    }
    setEditing(null);
  };
  const deleteAddr = (id) => {
    setList(l => {
      const filtered = l.filter(a => a.id !== id);
      // if deleted was default, make first remaining the default
      if (l.find(a=>a.id===id)?.isDefault && filtered.length > 0) filtered[0].isDefault = true;
      return filtered;
    });
  };
  const setDefault = (id) => setList(l => l.map(a => ({...a, isDefault: a.id === id})));

  const LABELS = ["Home", "Work", "Storage", "Other"];

  return (
    <div className="inhand-sheet-backdrop" style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:600,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div className="inhand-sheet" style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 44px",width:"100%",maxWidth:430,maxHeight:"85vh",overflowY:"auto" }}>

        {/* Header */}
        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20 }}>
          <div>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>
              {editing ? (editing==="new" ? "Add Address" : "Edit Address") : "📍 My Addresses"}
            </div>
            {!editing && <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>Up to 2 addresses — used for shipping labels</div>}
          </div>
          <button onClick={editing ? ()=>setEditing(null) : onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>
            {editing ? "←" : "✕"}
          </button>
        </div>

        {/* LIST VIEW */}
        {!editing && (
          <>
            {list.length === 0 && (
              <div style={{ textAlign:"center",padding:"32px 0",color:"#ccc" }}>
                <div style={{ fontSize:40,marginBottom:10 }}>📭</div>
                <div style={{ fontWeight:700,fontSize:14,color:"#bbb" }}>No addresses saved yet</div>
              </div>
            )}

            {list.map((addr, i) => (
              <div key={addr.id} style={{ background:addr.isDefault?"#f0fff8":"#f9f9f9", border:`2px solid ${addr.isDefault?"#00b894":"transparent"}`, borderRadius:18, padding:"16px", marginBottom:12 }}>
                <div style={{ display:"flex",alignItems:"flex-start",justifyContent:"space-between",marginBottom:8 }}>
                  <div style={{ display:"flex",alignItems:"center",gap:8 }}>
                    <span style={{ fontSize:18 }}>{addr.label==="Home"?"🏠":addr.label==="Work"?"🏢":addr.label==="Storage"?"📦":"📍"}</span>
                    <div>
                      <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50",display:"flex",alignItems:"center",gap:6 }}>
                        {addr.label}
                        {addr.isDefault && <span style={{ fontSize:9,background:"#00b894",color:"#fff",borderRadius:5,padding:"2px 7px",fontWeight:700 }}>DEFAULT</span>}
                      </div>
                      <div style={{ fontSize:12,color:"#555",marginTop:3 }}>{addr.name}</div>
                    </div>
                  </div>
                  <div style={{ display:"flex",gap:6 }}>
                    <button onClick={()=>openEdit(addr)} style={{ background:"#E4EBF2",border:"none",borderRadius:8,padding:"5px 10px",fontSize:11,fontWeight:700,color:"#555",cursor:"pointer" }}>Edit</button>
                    <button onClick={()=>deleteAddr(addr.id)} style={{ background:"#fff0f0",border:"none",borderRadius:8,padding:"5px 10px",fontSize:11,fontWeight:700,color:"#ff6b6b",cursor:"pointer" }}>Del</button>
                  </div>
                </div>
                <div style={{ fontSize:12,color:"#888",lineHeight:1.6,paddingLeft:26 }}>
                  {addr.street}<br/>{addr.city}, {addr.state} {addr.zip}
                  {addr.phone ? <><br/>☎ {addr.phone}</> : <><br/><span style={{ color:"#c0392b" }}>Phone missing — required for labels</span></>}
                </div>
                {!addr.isDefault && (
                  <button onClick={()=>setDefault(addr.id)} style={{ marginTop:10,background:"transparent",border:"1.5px solid #00b894",borderRadius:10,padding:"6px 14px",fontSize:11,fontWeight:700,color:"#00b894",cursor:"pointer" }}>
                    Set as Default
                  </button>
                )}
              </div>
            ))}

            {list.length < 2 && (
              <button onClick={openNew} style={{ width:"100%",background:"#f9f9f9",border:"1.5px dashed #ddd",borderRadius:16,padding:"14px",fontSize:13,fontWeight:700,color:"#aaa",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",gap:8,marginBottom:16 }}>
                <span style={{ fontSize:20 }}>➕</span> Add Address {list.length > 0 ? "(2 max)" : ""}
              </button>
            )}

            <Btn onClick={()=>{ onSave(list); onClose(); }} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>
              Save Addresses
            </Btn>
          </>
        )}

        {/* FORM VIEW */}
        {editing && (
          <>
            {/* Label picker */}
            <div style={{ marginBottom:14 }}>
              <div style={{ fontSize:11,fontWeight:700,color:"#aaa",marginBottom:8,letterSpacing:0.8 }}>ADDRESS LABEL</div>
              <div style={{ display:"flex",gap:8 }}>
                {LABELS.map(l => (
                  <button key={l} onClick={()=>setF("label",l)} style={{ flex:1,background:form.label===l?"#2C3E50":"#EEF2F7",border:"none",borderRadius:10,padding:"8px 4px",fontSize:11,fontWeight:700,color:form.label===l?"#fff":"#888",cursor:"pointer",transition:"all 0.15s" }}>
                    {l==="Home"?"🏠":l==="Work"?"🏢":l==="Storage"?"📦":"📍"} {l}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display:"flex",flexDirection:"column",gap:10,marginBottom:20 }}>
              <input value={form.name} onChange={e=>setF("name",e.target.value)} placeholder="Full name *" style={IS} />
              <input value={form.street} onChange={e=>setF("street",e.target.value)} placeholder="Street address *" style={IS} />
              <div style={{ display:"grid",gridTemplateColumns:"2fr 1fr 1fr",gap:8 }}>
                <input value={form.city} onChange={e=>setF("city",e.target.value)} placeholder="City *" style={IS} />
                <input value={form.state} onChange={e=>setF("state",e.target.value)} placeholder="State" maxLength={2} style={{...IS,textTransform:"uppercase"}} />
                <input value={form.zip} onChange={e=>setF("zip",e.target.value)} placeholder="ZIP *" maxLength={5} style={IS} />
              </div>
              <input value={form.phone} onChange={e=>setF("phone",e.target.value)} placeholder="Phone * (USPS labels)" inputMode="tel" autoComplete="tel" style={IS} />
              <div style={{ fontSize:11, color:"#888", marginTop:-4 }}>Required for shipping labels — never shown to other collectors in chat.</div>
            </div>

            <div style={{ display:"flex",gap:8 }}>
              <button onClick={()=>setEditing(null)} style={{ flex:1,background:"#EEF2F7",border:"none",borderRadius:12,padding:"12px",fontWeight:700,fontSize:13,color:"#555",cursor:"pointer" }}>Cancel</button>
              <Btn onClick={saveForm} style={{ flex:2,background:"#2C3E50",color:"#fff" }}>
                {editing==="new" ? "Add Address" : "Save Changes"}
              </Btn>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ─── PACKAGING GUIDE MODAL ────────────────────────────────────────────────────
function PackagingGuideModal({ figureValue, onConfirm, onClose }) {
  const hasInsurance = figureValue >= 100;
  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 44px",width:"100%",maxWidth:430,maxHeight:"85vh",overflowY:"auto" }}>
        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:16 }}>
          <div>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>📦 Packaging Guidelines</div>
            <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>Pack it right — protect your buyer and your rating</div>
          </div>
          <button onClick={onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
        </div>

        {/* Insurance notice */}
        {hasInsurance && (
          <div style={{ background:"#f0fff8",border:"1.5px solid #00b89433",borderRadius:14,padding:"12px 14px",marginBottom:16,display:"flex",gap:10 }}>
            <span style={{ fontSize:20 }}>🛡️</span>
            <div>
              <div style={{ fontWeight:800,fontSize:13,color:"#00b894" }}>USPS Insurance Included</div>
              <div style={{ fontSize:11,color:"#555",marginTop:3,lineHeight:1.5 }}>
                This item is valued at <strong>${figureValue}</strong> — USPS insurance is automatically added to your label at no extra cost. If the item is damaged in transit, the buyer can file a damage dispute and you can claim through USPS.
              </div>
            </div>
          </div>
        )}

        {/* Tips */}
        <div style={{ display:"flex",flexDirection:"column",gap:10,marginBottom:20 }}>
          {PACKAGING_TIPS.map((tip,i) => (
            <div key={i} style={{ display:"flex",gap:12,alignItems:"flex-start",background:"#f9f9f9",borderRadius:14,padding:"12px 14px" }}>
              <span style={{ fontSize:22,flexShrink:0 }}>{tip.icon}</span>
              <div style={{ fontSize:12,color:"#555",lineHeight:1.5 }}>{tip.tip}</div>
            </div>
          ))}
        </div>

        {/* USPS claim info */}
        <div style={{ background:"#EAF1FA",border:"1.5px solid #3A7BD533",borderRadius:14,padding:"12px 14px",marginBottom:20 }}>
          <div style={{ fontWeight:700,fontSize:12,color:"#3A7BD5",marginBottom:6 }}>🏛️ If your shipment is damaged</div>
          <div style={{ fontSize:11,color:"#555",lineHeight:1.6 }}>
            The buyer will file a damage dispute in the app. Escrow stays frozen. You can then file a USPS insurance claim at <strong>usps.com/help/claims.htm</strong> with photos of the damaged packaging. Claims typically resolve in 5–10 business days.
          </div>
        </div>

        <Btn onClick={onConfirm} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>
          I've Read This — Generate Label →
        </Btn>
      </div>
    </div>
  );
}

// ─── DISPUTE MODAL ────────────────────────────────────────────────────────────
const DISPUTE_REASONS = [
  { id:"not_as_described", label:"Not as described",    icon:"🔍", detail:"The figure looks different from the listing photos or description." },
  { id:"not_received",     label:"Never arrived",       icon:"📭", detail:"The package was not delivered or tracking shows no movement." },
  { id:"damaged",          label:"Arrived damaged",     icon:"💔", detail:"The figure or packaging was damaged during shipping transit.", uspsInsurance:true },
  { id:"wrong_item",       label:"Wrong item sent",     icon:"❓", detail:"I received a completely different figure than what I ordered." },
  { id:"other",            label:"Other issue",         icon:"⚠️", detail:"Something else went wrong with this transaction." },
];

const PACKAGING_TIPS = [
  { icon:"📦", tip:"Double-box fragile or high-value figures — place inner box inside a larger outer box with 2\" of padding between them." },
  { icon:"🫧", tip:"Wrap the figure in at least 2 layers of bubble wrap. For carded figures, use additional cardboard backing." },
  { icon:"🚫", tip:"Never use newspaper — it shifts during transit and provides almost no protection." },
  { icon:"📋", tip:"Include a packing slip inside with your username, the buyer's username, and the order number." },
  { icon:"🏷️", tip:"Write FRAGILE on all sides of the outer box and use fragile tape on seams." },
  { icon:"💰", tip:"For items over $100 — USPS insurance is automatically added to your label to cover damage in transit." },
];

function DisputeModal({ txn, shipment, disputeKind = "purchase", onSubmit, onClose }) {
  const [step, setStep] = useState("reason");   // reason | detail | confirm | done
  const [reason, setReason] = useState(null);
  const [detail, setDetail] = useState("");
  const isTrade = disputeKind === "trade";
  const purchaseDeliveredMs = shipment?.deliveredAt
    ? Date.now() - new Date(shipment.deliveredAt).getTime()
    : 0;
  const withinPurchaseWindow =
    !shipment?.deliveredAt || purchaseDeliveredMs < 7 * 24 * 3600000;
  const tradeStartMs = txn?.date ? new Date(`${txn.date}T12:00:00`).getTime() : 0;
  const withinTradeWindow =
    !isTrade || !tradeStartMs || Date.now() - tradeStartMs < 30 * 24 * 3600000;
  const withinWindow = isTrade ? withinTradeWindow : withinPurchaseWindow;

  if (!withinWindow) return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"28px 20px 40px",width:"100%",maxWidth:430,textAlign:"center" }}>
        <div style={{ fontSize:52,marginBottom:12 }}>⏰</div>
        <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50",marginBottom:8 }}>Dispute Window Closed</div>
        <div style={{ fontSize:13,color:"#aaa",marginBottom:20 }}>
          {isTrade
            ? "Trade issues must be reported within 30 days of the trade date."
            : "Disputes must be filed within 7 days of delivery. Funds may have already been released to the seller."}
        </div>
        <Btn onClick={onClose} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>OK</Btn>
      </div>
    </div>
  );

  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 40px",width:"100%",maxWidth:430,maxHeight:"85vh",overflowY:"auto" }}>
        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20 }}>
          <div>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>{isTrade ? "🤝 Report a trade issue" : "🚨 Report a Problem"}</div>
            <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>
              {isTrade ? `${txn.cardName}` : `${txn.cardName} · $${txn.amount}`}
            </div>
          </div>
          <button onClick={step==="reason"?onClose:()=>setStep("reason")} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>{step==="reason"?"✕":"←"}</button>
        </div>

        {/* 7d window warning */}
        {shipment?.deliveredAt && !isTrade && (
          <div style={{ background:"#fff8e6",border:"1.5px solid #f9ca24",borderRadius:12,padding:"10px 14px",marginBottom:16,display:"flex",gap:8,alignItems:"center" }}>
            <span style={{ fontSize:16 }}>⏱️</span>
            <div style={{ fontSize:11,fontWeight:600,color:"#f0932b" }}>
              You have 7 days from delivery to file a dispute. Escrow will be frozen immediately.
            </div>
          </div>
        )}
        {isTrade && (
          <div style={{ background:"#EAF1FA",border:"1.5px solid #DCE6F0",borderRadius:12,padding:"10px 14px",marginBottom:16,display:"flex",gap:8,alignItems:"center" }}>
            <span style={{ fontSize:16 }}>🤝</span>
            <div style={{ fontSize:11,fontWeight:600,color:"#3A7BD5" }}>
              Trade disputes do not freeze a delivery escrow. Our team will review and may contact both traders.
            </div>
          </div>
        )}

        {/* STEP: REASON */}
        {step==="reason" && (
          <>
            <div style={{ fontWeight:700,fontSize:13,color:"#555",marginBottom:12 }}>What's the issue?</div>
            {DISPUTE_REASONS.map(r => (
              <div key={r.id} onClick={()=>setReason(r)} style={{ background:reason?.id===r.id?"#fff0f0":"#f9f9f9", border:`2px solid ${reason?.id===r.id?"#ff6b6b":"transparent"}`, borderRadius:16, padding:"14px 16px", marginBottom:10, cursor:"pointer", display:"flex", alignItems:"center", gap:12, transition:"all 0.15s" }}>
                <span style={{ fontSize:26 }}>{r.icon}</span>
                <div>
                  <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50" }}>{r.label}</div>
                  <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>{r.detail}</div>
                </div>
                {reason?.id===r.id && <div style={{ marginLeft:"auto",width:20,height:20,borderRadius:"50%",background:"#ff6b6b",display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,color:"#fff",flexShrink:0 }}>✓</div>}
              </div>
            ))}
            <Btn onClick={()=>{ if(reason) setStep("detail"); }} style={{ background:reason?"#2C3E50":"#eee",color:reason?"#fff":"#aaa",width:"100%",marginTop:6,cursor:reason?"pointer":"default" }}>Continue →</Btn>
          </>
        )}

        {/* STEP: DETAIL */}
        {step==="detail" && (
          <>
            <div style={{ background:"#f9f9f9",borderRadius:14,padding:"12px 14px",marginBottom:16,display:"flex",alignItems:"center",gap:10 }}>
              <span style={{ fontSize:24 }}>{reason?.icon}</span>
              <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50" }}>{reason?.label}</div>
            </div>

            {/* Extra guidance for damage claims */}
            {reason?.id === "damaged" && (
              <div style={{ background:"#fff8e6",border:"1.5px solid #f9ca24",borderRadius:14,padding:"12px 14px",marginBottom:14 }}>
                <div style={{ fontWeight:700,fontSize:12,color:"#f0932b",marginBottom:8 }}>📸 Photos required for damage claims</div>
                {["The damaged figure (all angles)","The outer box — show all sides","Inner packaging and cushioning","The shipping label clearly visible"].map((t,i)=>(
                  <div key={i} style={{ display:"flex",gap:6,marginBottom:4 }}>
                    <span style={{ color:"#f0932b",fontWeight:700,fontSize:11 }}>✓</span>
                    <span style={{ fontSize:11,color:"#555" }}>{t}</span>
                  </div>
                ))}
                <div style={{ marginTop:10,background:"rgba(255,255,255,0.7)",borderRadius:10,padding:"8px 12px" }}>
                  <div style={{ fontSize:11,fontWeight:700,color:"#3A7BD5" }}>🏛️ USPS Insurance Claim</div>
                  <div style={{ fontSize:11,color:"#555",marginTop:3,lineHeight:1.5 }}>File at <strong>usps.com/help/claims.htm</strong> — our admin will assist after reviewing your dispute.</div>
                </div>
              </div>
            )}

            <div style={{ fontWeight:700,fontSize:13,color:"#555",marginBottom:8 }}>Describe the issue</div>
            <textarea
              value={detail} onChange={e=>setDetail(e.target.value)}
              placeholder={reason?.id==="damaged" ? "Describe the damage — what broke, how was it packaged, what did the box look like when it arrived…" : "Please describe what happened in as much detail as possible. Include photos if available..."}
              rows={5}
              style={{ ...IS, resize:"vertical", lineHeight:1.5, marginBottom:16 }}
            />
            <div style={{ background:"#EAF1FA",borderRadius:12,padding:"10px 14px",marginBottom:20,fontSize:11,color:"#3A7BD5",fontWeight:600 }}>
              📸 {reason?.id==="damaged" ? "Upload photos when admin contacts you — keep originals safe." : "Once submitted, an admin will contact you to request photos. Keep photos of the figure and packaging ready."}
            </div>
            <Btn onClick={()=>{ if(detail.length>10) setStep("confirm"); }} style={{ background:detail.length>10?"#2C3E50":"#eee",color:detail.length>10?"#fff":"#aaa",width:"100%" }}>Review Dispute →</Btn>
          </>
        )}

        {/* STEP: CONFIRM */}
        {step==="confirm" && (
          <>
            <div style={{ background:"#fff0f0",border:"2px solid #ff6b6b",borderRadius:16,padding:"16px",marginBottom:16 }}>
              <div style={{ fontWeight:800,fontSize:14,color:"#ff6b6b",marginBottom:10 }}>⚠️ Before you submit</div>
              {[
                isTrade ? "Support will review your report and may message both parties" : "Escrow will be frozen — seller cannot receive funds until resolved",
                "Admin will review within 24 hours",
                "False disputes may affect your account rating",
                isTrade ? "Be ready to share photos or tracking if asked" : "You may be asked to return the item if a refund is granted",
              ].map((t,i) => (
                <div key={i} style={{ display:"flex",gap:8,marginBottom:6,alignItems:"flex-start" }}>
                  <span style={{ color:"#ff6b6b",fontSize:12,marginTop:1 }}>•</span>
                  <span style={{ fontSize:12,color:"#555" }}>{t}</span>
                </div>
              ))}
            </div>
            <div style={{ background:"#f9f9f9",borderRadius:14,padding:"12px 14px",marginBottom:20 }}>
              <div style={{ fontSize:11,fontWeight:700,color:"#aaa",marginBottom:6 }}>YOUR DISPUTE</div>
              <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50",marginBottom:4 }}>{reason?.label}</div>
              <div style={{ fontSize:12,color:"#888",lineHeight:1.5 }}>{detail}</div>
            </div>
            <div style={{ display:"flex",gap:8 }}>
              <button onClick={()=>setStep("detail")} style={{ flex:1,background:"#EEF2F7",border:"none",borderRadius:12,padding:"12px",fontWeight:700,fontSize:13,color:"#555",cursor:"pointer" }}>← Back</button>
              <Btn onClick={()=>{ onSubmit({ txn, shipment, reason: reason.id, detail, disputeKind }); setStep("done"); }} style={{ flex:2,background:"linear-gradient(135deg,#ff6b6b,#ee5a24)",color:"#fff" }}>Submit Dispute 🚨</Btn>
            </div>
          </>
        )}

        {/* STEP: DONE */}
        {step==="done" && (
          <div style={{ textAlign:"center",padding:"20px 0" }}>
            <div style={{ fontSize:52,marginBottom:14 }}>{isTrade ? "🤝" : "🔒"}</div>
            <div style={{ fontWeight:800,fontSize:20,color:"#2C3E50",marginBottom:8 }}>{isTrade ? "Report received" : "Dispute Filed"}</div>
            <div style={{ fontSize:13,color:"#aaa",marginBottom:6 }}>{isTrade ? "Support will follow up if needed" : "Escrow is now frozen"}</div>
            <div style={{ background:"#f9f9f9",borderRadius:14,padding:"14px",marginBottom:24,textAlign:"left" }}>
              {[
                ["Status", "Under Review 🔍"],
                ["Response time", "Within 24 hours"],
                ["Your case", isTrade ? "Trade dispute logged" : "Logged & assigned"],
              ].map(([l,v])=>(
                <div key={l} style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
                  <span style={{ fontSize:12,color:"#aaa" }}>{l}</span>
                  <span style={{ fontSize:12,fontWeight:700,color:"#2C3E50" }}>{v}</span>
                </div>
              ))}
            </div>
            <Btn onClick={onClose} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Done</Btn>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── RATING MODAL ─────────────────────────────────────────────────────────────
function RatingModal({ txn, otherUser, isBuyer, onSubmit, onClose }) {
  const [score, setScore] = useState(0);
  const [hovered, setHovered] = useState(0);
  const [comment, setComment] = useState("");
  const [done, setDone] = useState(false);

  const QUICK = isBuyer
    ? ["Fast payment","Great communicator","Would trade again","Smooth transaction"]
    : ["Item as described","Well packaged","Fast shipper","Accurate photos"];

  if (done) return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"center",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:28,padding:"40px 32px",maxWidth:360,width:"90%",textAlign:"center" }}>
        <div style={{ fontSize:52,marginBottom:14 }}>⭐</div>
        <div style={{ fontWeight:800,fontSize:20,color:"#2C3E50",marginBottom:8 }}>Rating Submitted!</div>
        <div style={{ fontSize:13,color:"#aaa",marginBottom:20 }}>{otherUser?.username}'s rating has been updated</div>
        <Btn onClick={onClose} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Done</Btn>
      </div>
    </div>
  );

  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 44px",width:"100%",maxWidth:430,maxHeight:"85vh",overflowY:"auto" }}>
        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20 }}>
          <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>Rate this {isBuyer?"seller":"buyer"}</div>
          <button onClick={onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
        </div>

        {/* Other user */}
        <div style={{ display:"flex",alignItems:"center",gap:12,background:"#f9f9f9",borderRadius:16,padding:"14px",marginBottom:20 }}>
          <div style={{ width:48,height:48,borderRadius:"50%",background:"#E4EBF2",display:"flex",alignItems:"center",justifyContent:"center",fontSize:26 }}>{otherUser?.avatar}</div>
          <div>
            <div style={{ fontWeight:800,fontSize:15,color:"#2C3E50" }}>{otherUser?.username}</div>
            <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>Transaction: {txn.cardName}</div>
            <div style={{ fontSize:11,color:"#aaa" }}>Current rating: ⭐ {otherUser?.rating}</div>
          </div>
        </div>

        {/* Star picker */}
        <div style={{ textAlign:"center",marginBottom:20 }}>
          <div style={{ fontSize:12,fontWeight:700,color:"#555",marginBottom:12 }}>How was your experience?</div>
          <div style={{ display:"flex",justifyContent:"center",gap:8 }}>
            {[1,2,3,4,5].map(s => (
              <span key={s}
                onMouseEnter={()=>setHovered(s)} onMouseLeave={()=>setHovered(0)}
                onClick={()=>setScore(s)}
                style={{ fontSize:40,cursor:"pointer",transition:"transform 0.15s",transform:(hovered||score)>=s?"scale(1.2)":"scale(1)",filter:(hovered||score)>=s?"none":"grayscale(1)" }}
              >⭐</span>
            ))}
          </div>
          {score > 0 && (
            <div style={{ marginTop:8,fontWeight:800,fontSize:14,color: score>=4?"#00b894":score===3?"#f0932b":"#ff6b6b" }}>
              {["","😞 Poor","😕 Below average","😐 OK","😊 Good","🤩 Excellent!"][score]}
            </div>
          )}
        </div>

        {/* Quick tags */}
        <div style={{ marginBottom:14 }}>
          <div style={{ fontSize:12,fontWeight:700,color:"#555",marginBottom:8 }}>Quick tags (optional)</div>
          <div style={{ display:"flex",gap:6,flexWrap:"wrap" }}>
            {QUICK.map(q => {
              const active = comment.includes(q);
              return (
                <button key={q} onClick={()=>setComment(c => active ? c.replace(q+". ","").replace(q,"") : c+(c?". ":"")+q)}
                  style={{ background:active?"#2C3E50":"#EEF2F7",border:"none",borderRadius:20,padding:"6px 12px",fontSize:11,fontWeight:700,color:active?"#fff":"#888",cursor:"pointer",transition:"all 0.15s" }}>
                  {active?"✓ ":""}{q}
                </button>
              );
            })}
          </div>
        </div>

        {/* Comment */}
        <textarea
          value={comment} onChange={e=>setComment(e.target.value)}
          placeholder={`Tell others about your experience with ${otherUser?.username}…`}
          rows={3}
          style={{ ...IS, resize:"none", lineHeight:1.5, marginBottom:20 }}
        />

        <Btn onClick={()=>{ if(score>0){ onSubmit({ txn, toUserId:otherUser?.id, score, comment, type:isBuyer?"buyer_to_seller":"seller_to_buyer" }); setDone(true); } }}
          style={{ background:score>0?"linear-gradient(135deg,#f9ca24,#f0932b)":"#eee",color:score>0?"#fff":"#aaa",width:"100%",cursor:score>0?"pointer":"default" }}>
          Submit Rating ⭐
        </Btn>
      </div>
    </div>
  );
}

// ─── CONTENT FILTER ───────────────────────────────────────────────────────────
const PII_PATTERNS = [
  { pattern: /\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/,                              label: "phone number"       },
  { pattern: /\b\d{10,11}\b/,                                                    label: "phone number"       },
  { pattern: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/,                    label: "email address"      },
  { pattern: /\b(https?:\/\/|www\.)\S+/i,                                        label: "external link"      },
  { pattern: /\b\S+\.(com|net|org|io|co)\b/i,                                   label: "external link"      },
  { pattern: /@[a-zA-Z0-9_.]{2,}/,                                               label: "social media handle"},
  { pattern: /\b(venmo|cashapp|zelle|cash app)\b/i,                             label: "payment app"        },
  { pattern: /\b(snapchat|instagram|insta|telegram|whatsapp|signal|discord)\b/i,label: "external platform"  },
  { pattern: /\b(text me|call me|dm me|my number|reach me)\b/i,                 label: "off-platform request"},
];

function scanMessage(text) {
  for (const { pattern, label } of PII_PATTERNS) {
    if (pattern.test(text)) return { blocked: true, label };
  }
  return { blocked: false };
}

// ─── MESSAGING SCREEN ─────────────────────────────────────────────────────────
function MessagingScreen({ threads, activeThreadId, setActiveThread, currentUserId, getUser, onSend, onFlag }) {
  const [input, setInput] = useState("");
  const [blocked, setBlocked] = useState(null); // { label } when blocked
  const [showWarning, setShowWarning] = useState(false);
  const bottomRef = useRef(null);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const thread = threads.find(t => t.id === activeThreadId);

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [thread?.messages?.length, activeThreadId]);

  useEffect(() => {
    const onKeyboard = () => {
      setTimeout(scrollToBottom, 50);
      setTimeout(scrollToBottom, 300);
    };
    window.addEventListener("inhand:keyboard-show", onKeyboard);
    return () => window.removeEventListener("inhand:keyboard-show", onKeyboard);
  }, [activeThreadId]);

  const handleSend = () => {
    const text = input.trim();
    if (!text) return;
    const scan = scanMessage(text);
    if (scan.blocked) {
      setBlocked(scan);
      onFlag && onFlag(thread?.id, text, scan.label);
      return;
    }
    onSend(thread.id, text);
    setInput("");
    setBlocked(null);
  };

  const handleInputChange = (val) => {
    setInput(val);
    if (blocked) setBlocked(null); // clear error on edit
  };

  // ── THREAD LIST ──
  if (!activeThreadId) return (
    <div className="inhand-messages">
      <div className="inhand-messages-list">
      <div style={{ fontWeight:800, fontSize:18, color:"#2C3E50", marginBottom:4 }}>Messages 💬</div>
      <div style={{ fontSize:12, color:"#bbb", marginBottom:16 }}>Your trade conversations</div>

      {threads.length === 0 ? (
        <div style={{ textAlign:"center", padding:"40px 0" }}>
          <div style={{ fontSize:52, marginBottom:14 }}>💬</div>
          <div style={{ fontWeight:700, fontSize:16, color:"#bbb" }}>No messages yet</div>
          <div style={{ fontSize:12, color:"#ccc", marginTop:6 }}>Start a conversation from any listing</div>
        </div>
      ) : threads.map(th => {
        const otherId = th.participants.find(p => p !== currentUserId);
        const other = getUser(otherId);
        const lastMsg = th.messages[th.messages.length - 1];
        const isUnread = lastMsg && lastMsg.from !== currentUserId;
        return (
          <div key={th.id} onClick={() => setActiveThread(th.id)}
            style={{ background:"#fff", borderRadius:18, padding:"14px 16px", marginBottom:10, boxShadow:"0 2px 10px rgba(0,0,0,0.05)", border:`1px solid ${isUnread?"#4A90D9":"#E4EBF2"}`, cursor:"pointer", display:"flex", gap:12, alignItems:"center" }}>
            <div style={{ position:"relative", flexShrink:0 }}>
              <div style={{ width:48, height:48, borderRadius:"50%", background:"#E4EBF2", display:"flex", alignItems:"center", justifyContent:"center", fontSize:26 }}>{other?.avatar}</div>
              {isUnread && <div style={{ position:"absolute", top:-2, right:-2, width:12, height:12, background:"#4A90D9", borderRadius:"50%", border:"2px solid #fff" }} />}
            </div>
            <div style={{ flex:1, minWidth:0 }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:3, gap:8, flexWrap:"wrap" }}>
                <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
                  <div style={{ fontWeight:800, fontSize:14, color:"#2C3E50" }}>{other?.username}</div>
                  {other?.verified && <VerifiedInHandBadge compact />}
                </div>
                <div style={{ fontSize:10, color:"#ccc" }}>{lastMsg?.ts?.slice(5,16) || ""}</div>
              </div>
              {th.cardName && (
                <div style={{ display:"flex", alignItems:"center", gap:5, marginBottom:4 }}>
                  <ListingThumb src={th.cardImage} size={18} radius={5} />
                  <span style={{ fontSize:10, color:"#aaa", fontWeight:600 }}>{th.cardName}</span>
                </div>
              )}
              <div style={{ fontSize:12, color:isUnread?"#2C3E50":"#aaa", fontWeight:isUnread?700:400, whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>
                {lastMsg ? (lastMsg.from===currentUserId?"You: ":"")+messagePreviewLabel(lastMsg.text) : "Start the conversation"}
              </div>
              {th.flagCount > 0 && <span style={{ fontSize:9, background:"#fff0f0", color:"#ff6b6b", borderRadius:5, padding:"1px 6px", fontWeight:700 }}>⚠️ {th.flagCount} flagged</span>}
            </div>
            <div style={{ fontSize:18, color:"#ddd", flexShrink:0 }}>›</div>
          </div>
        );
      })}
      </div>
    </div>
  );

  // ── CHAT VIEW ──
  const otherId = thread?.participants.find(p => p !== currentUserId);
  const other = getUser(otherId);

  return (
    <div className="inhand-messages inhand-messages-chat inhand-messages-chat--active">

      {/* Chat header */}
      <div className="inhand-messages-chat-header">
        <button onClick={() => { setActiveThread(null); setBlocked(null); }} style={{ background:"#E4EBF2", border:"none", borderRadius:10, padding:"6px 10px", fontWeight:700, fontSize:13, color:"#555", cursor:"pointer" }}>←</button>
        <div style={{ width:38, height:38, borderRadius:"50%", background:"#E4EBF2", display:"flex", alignItems:"center", justifyContent:"center", fontSize:22 }}>{other?.avatar}</div>
        <div style={{ flex:1 }}>
          <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
            <div style={{ fontWeight:800, fontSize:14, color:"#2C3E50" }}>{other?.username}</div>
            {other?.verified && <VerifiedInHandBadge compact />}
          </div>
          <div style={{ fontSize:10, color:"#aaa" }}>⭐ {other?.rating} · {other?.tradesCompleted} trades</div>
        </div>
        {thread?.cardImage && (
          <div style={{ background:"#EEF2F7", borderRadius:10, padding:"5px 10px", display:"flex", alignItems:"center", gap:6 }}>
            <ListingThumb src={thread.cardImage} size={22} radius={6} />
            <span style={{ fontSize:10, fontWeight:700, color:"#555", maxWidth:80, whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>{thread.cardName}</span>
          </div>
        )}
      </div>

      {/* Safety banner */}
      {!showWarning ? (
        <div className="inhand-messages-banner" style={{ display:"flex", alignItems:"center", gap:8, cursor:"pointer" }} onClick={()=>setShowWarning(true)}>
          <span style={{ fontSize:14 }}>🛡️</span>
          <span style={{ fontSize:11, color:"#3A7BD5", fontWeight:600, flex:1 }}>Keep conversations on In Hand for your protection</span>
          <span style={{ fontSize:11, color:"#90B8E8", fontWeight:700 }}>Why? ›</span>
        </div>
      ) : (
        <div className="inhand-messages-banner">
          <div style={{ fontWeight:800, fontSize:13, color:"#3A7BD5", marginBottom:6 }}>🛡️ Why we keep chats on platform</div>
          <div style={{ fontSize:11, color:"#555", lineHeight:1.6, marginBottom:8 }}>
            Sharing phone numbers, emails, or social handles bypasses our escrow protection. If a deal goes wrong off-platform, we can't help you recover funds or resolve disputes. Sharing payment apps like Venmo or CashApp also voids buyer protection.
          </div>
          <div style={{ fontSize:11, color:"#888", marginBottom:8 }}>
            <strong>Blocked automatically:</strong> phone numbers · emails · social handles · external links · payment apps
          </div>
          <button onClick={()=>setShowWarning(false)} style={{ fontSize:11, fontWeight:700, color:"#3A7BD5", background:"none", border:"none", cursor:"pointer", padding:0 }}>Got it ✓</button>
        </div>
      )}

      {/* Messages */}
      <div className="inhand-messages-scroll" ref={scrollRef}>
        {thread?.messages.length === 0 && (
          <div style={{ textAlign:"center", padding:"24px 0", color:"#ccc" }}>
            <div style={{ fontSize:36, marginBottom:8 }}>👋</div>
            <div style={{ fontSize:13, fontWeight:600 }}>Say hi to {other?.username}!</div>
            <div style={{ fontSize:11, color:"#ddd", marginTop:4 }}>Ask about accessories, condition, yellowing — anything!</div>
          </div>
        )}
        {thread?.messages.map((msg, i) => {
          const isMe = msg.from === currentUserId;
          const showAvatar = !isMe && (i===0 || thread.messages[i-1]?.from !== msg.from);
          const isSystemMsg = msg.type === "system";
          if (isSystemMsg) return (
            <div key={msg.id} style={{ textAlign:"center", margin:"4px 0" }}>
              <span style={{ fontSize:10, background:"#E4EBF2", color:"#aaa", borderRadius:20, padding:"3px 12px", fontWeight:600 }}>{msg.text}</span>
            </div>
          );
          return (
            <div key={msg.id} style={{ display:"flex", gap:8, alignItems:"flex-end", flexDirection:isMe?"row-reverse":"row" }}>
              {!isMe && (
                <div style={{ width:28, height:28, borderRadius:"50%", background:"#E4EBF2", display:"flex", alignItems:"center", justifyContent:"center", fontSize:16, flexShrink:0, opacity:showAvatar?1:0 }}>{other?.avatar}</div>
              )}
              <div style={{ maxWidth:"72%" }}>
                <div style={{ background:isMe?"#2C3E50":"#EEF2F7", color:isMe?"#fff":"#2C3E50", borderRadius:isMe?"18px 18px 4px 18px":"18px 18px 18px 4px", padding:isHttpImageUrl(msg.text)?"6px":"10px 14px", fontSize:13, lineHeight:1.4, fontWeight:500, boxShadow:isMe?"0 2px 8px rgba(26,26,46,0.2)":"0 1px 4px rgba(0,0,0,0.06)", overflow:"hidden" }}>
                  {isHttpImageUrl(msg.text) ? (
                    <img src={msg.text.trim()} alt="Attachment" style={{ display:"block", maxWidth:"100%", maxHeight:220, borderRadius:12, objectFit:"cover" }} />
                  ) : (
                    msg.text
                  )}
                </div>
                <div style={{ fontSize:9, color:"#ccc", marginTop:3, textAlign:isMe?"right":"left" }}>{msg.ts}</div>
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {/* Blocked message warning */}
      {blocked && (
        <div className="inhand-messages-blocked" style={{ display:"flex", gap:10, alignItems:"flex-start" }}>
          <span style={{ fontSize:18, flexShrink:0 }}>🚫</span>
          <div>
            <div style={{ fontWeight:800, fontSize:12, color:"#ff6b6b" }}>Message blocked — {blocked.label} detected</div>
            <div style={{ fontSize:11, color:"#888", marginTop:2 }}>Sharing personal contact info violates our safety policy and removes your buyer protection. Please keep all communication on In Hand.</div>
          </div>
        </div>
      )}

      {/* Input */}
      <div className="inhand-messages-composer">
        <input
          ref={inputRef}
          value={input}
          onChange={e => handleInputChange(e.target.value)}
          onFocus={() => {
            requestAnimationFrame(() => {
              inputRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
              scrollToBottom();
            });
            setTimeout(scrollToBottom, 150);
            setTimeout(scrollToBottom, 400);
          }}
          onKeyDown={e => { if (e.key==="Enter") handleSend(); }}
          placeholder="Message…"
          data-blocked={blocked ? "true" : "false"}
        />
        <button
          type="button"
          onClick={handleSend}
          className="inhand-messages-send"
          data-active={input.trim() && !blocked ? "true" : "false"}
          aria-label="Send message"
        >➤</button>
      </div>
    </div>
  );
}

// ─── EMAIL TEMPLATES ──────────────────────────────────────────────────────────
const EMAIL_TEMPLATES = [
  {
    id: "trade_confirmed",
    trigger: "Trade Confirmed",
    icon: "🤝",
    to: "Both traders",
    subject: "Your In Hand trade is confirmed! 🤝",
    color: "#00b894",
    sections: [
      { type:"hero", text:"Trade Confirmed!", sub:"Your figures are on their way." },
      { type:"figures", label:"YOU GIVE", figA:true, label2:"YOU RECEIVE", figB:true },
      { type:"row", items:[["Trader","RetroPlastic_Joe"],["Date","Nov 12, 2024"],["Trade ID","#TRD-8821"]] },
      { type:"receipt", rows:[["Trade fee (per party)","$2.00"],["Charged to","Each trader's wallet"]] },
      { type:"escrow", text:"Both figures must be shipped within 3 days. USPS Ground Advantage labels are available in the app." },
      { type:"cta", text:"View Trade in App", color:"#00b894" },
      { type:"footer" },
    ]
  },
  {
    id: "purchase_buyer",
    trigger: "Purchase — Buyer",
    icon: "🛒",
    to: "Buyer",
    subject: "Your purchase is confirmed — payment in escrow",
    color: "#3A7BD5",
    sections: [
      { type:"hero", text:"Payment Received!", sub:"Your funds are safely held in escrow." },
      { type:"receipt", rows:[["Item","Optimus Prime G1 Boxed"],["Condition","Brand New 📦"],["Item price","$580.00"],["Platform fee (5%)","$29.00"],["USPS Ground shipping","$19.95"],["Total charged","$628.95"]] },
      { type:"escrow", text:"Your payment is held securely until USPS tracking confirms delivery. Funds auto-release to the seller 7 days after delivery." },
      { type:"cta", text:"Track Your Order", color:"#3A7BD5" },
      { type:"footer" },
    ]
  },
  {
    id: "purchase_seller",
    trigger: "Purchase — Seller",
    icon: "💸",
    to: "Seller",
    subject: "You made a sale! Ship within 3 days 📦",
    color: "#f0932b",
    sections: [
      { type:"hero", text:"Item Sold!", sub:"Generate your label and ship within 3 days." },
      { type:"receipt", rows:[["Item","Optimus Prime G1 Boxed"],["Sale price","$580.00"],["Platform fee (5%)","- $29.00"],["You receive","$551.00"]] },
      { type:"info", text:"⏰ You must ship within 3 days or the order may be cancelled. Generate your prepaid USPS label in the app." },
      { type:"cta", text:"Generate Shipping Label", color:"#f0932b" },
      { type:"footer" },
    ]
  },
  {
    id: "shipped",
    trigger: "Item Shipped",
    icon: "📦",
    to: "Buyer",
    subject: "Your figure has shipped! 📦 Track it here",
    color: "#3A7BD5",
    sections: [
      { type:"hero", text:"On Its Way!", sub:"Your figure has been shipped via USPS Ground." },
      { type:"tracking", number:"9400111899223397607175", status:"Accepted at USPS facility", location:"Brooklyn, NY", date:"Nov 12, 2024" },
      { type:"row", items:[["Seller","RetroPlastic_Joe"],["Service","USPS Ground Advantage"],["Est. delivery","Nov 16–18, 2024"]] },
      { type:"escrow", text:"Remember: you have 7 days after delivery to report any problems before funds are released to the seller." },
      { type:"cta", text:"Track Package", color:"#3A7BD5" },
      { type:"footer" },
    ]
  },
  {
    id: "delivered",
    trigger: "Delivered",
    icon: "📬",
    to: "Buyer",
    subject: "Your figure was delivered! Funds release in 7d",
    color: "#f9ca24",
    sections: [
      { type:"hero", text:"Delivered!", sub:"Your package arrived — check it out!" },
      { type:"countdown", hours:48 },
      { type:"row", items:[["Delivered","Nov 16, 2024 at 2:34 PM"],["Location","Front Door"],["Signed by","Left at door"]] },
      { type:"info", text:"🔍 If there's a problem with your order — wrong item, damage, or not as described — open a dispute in the app before the 7-day window closes." },
      { type:"cta", text:"Report a Problem", color:"#ff6b6b" },
      { type:"footer" },
    ]
  },
  {
    id: "funds_released",
    trigger: "Funds Released",
    icon: "💰",
    to: "Seller",
    subject: "You've been paid! $551.00 in your wallet 💰",
    color: "#00b894",
    sections: [
      { type:"hero", text:"You've Been Paid!", sub:"Funds have been released to your In Hand wallet." },
      { type:"receipt", rows:[["Sale price","$580.00"],["Platform fee","- $29.00"],["Amount received","$551.00"],["Wallet balance","$1,809.70"]] },
      { type:"info", text:"💰 Your earnings are in your In Hand wallet. Withdraw to your bank or payment method anytime from the Wallet tab." },
      { type:"cta", text:"View Wallet", color:"#00b894" },
      { type:"footer" },
    ]
  },
  {
    id: "rate_trade",
    trigger: "Rate Your Trade",
    icon: "⭐",
    to: "Both parties",
    subject: "How was your trade with RetroPlastic_Joe? ⭐",
    color: "#f9ca24",
    sections: [
      { type:"hero", text:"Rate Your Experience", sub:"Help the community by leaving a rating." },
      { type:"stars" },
      { type:"info", text:"Your rating helps other collectors know who to trust. It only takes 10 seconds." },
      { type:"cta", text:"Leave a Rating", color:"#f9ca24" },
      { type:"footer" },
    ]
  },
  {
    id: "dispute_opened",
    trigger: "Dispute Opened",
    icon: "🚨",
    to: "Both parties",
    subject: "A dispute has been filed — escrow frozen 🔒",
    color: "#ff6b6b",
    sections: [
      { type:"hero", text:"Dispute Filed", sub:"Escrow is frozen while we review.", alert:true },
      { type:"receipt", rows:[["Item","Optimus Prime G1 Boxed"],["Reason","Not as described"],["Filed by","BotCollector88"],["Status","Under review"]] },
      { type:"info", text:"🔒 Funds are frozen and cannot be released until this dispute is resolved. Our team will review within 24 hours and may ask for photos." },
      { type:"cta", text:"View Dispute", color:"#ff6b6b" },
      { type:"footer" },
    ]
  },
];

function EmailTemplatePreview({ template }) {
  const accentColor = template.color;

  const renderSection = (s, i) => {
    switch(s.type) {
      case "hero": return (
        <div key={i} style={{ background: s.alert ? "#fff0f0" : `${accentColor}12`, borderRadius:12, padding:"24px 20px", textAlign:"center", marginBottom:16, border: s.alert ? `2px solid ${accentColor}` : "none" }}>
          <div style={{ fontSize:40, marginBottom:10 }}>{template.icon}</div>
          <div style={{ fontWeight:900, fontSize:22, color:"#2C3E50", marginBottom:6 }}>{s.text}</div>
          <div style={{ fontSize:13, color:"#888" }}>{s.sub}</div>
        </div>
      );
      case "receipt": return (
        <div key={i} style={{ background:"#f9f9f9", borderRadius:12, padding:"14px 16px", marginBottom:16 }}>
          {s.rows.map(([label,val],j)=>(
            <div key={j} style={{ display:"flex", justifyContent:"space-between", paddingBottom:j<s.rows.length-1?10:0, marginBottom:j<s.rows.length-1?10:0, borderBottom:j<s.rows.length-1?"1px solid #ebebeb":"none" }}>
              <span style={{ fontSize:12, color:"#888" }}>{label}</span>
              <span style={{ fontSize:12, fontWeight:j===s.rows.length-1?900:700, color:j===s.rows.length-1?accentColor:"#2C3E50" }}>{val}</span>
            </div>
          ))}
        </div>
      );
      case "row": return (
        <div key={i} style={{ display:"grid", gridTemplateColumns:`repeat(${s.items.length},1fr)`, gap:8, marginBottom:16 }}>
          {s.items.map(([label,val],j)=>(
            <div key={j} style={{ background:"#f9f9f9", borderRadius:10, padding:"10px 12px", textAlign:"center" }}>
              <div style={{ fontSize:10, color:"#aaa", fontWeight:700, marginBottom:4 }}>{label.toUpperCase()}</div>
              <div style={{ fontSize:12, fontWeight:700, color:"#2C3E50", lineHeight:1.3 }}>{val}</div>
            </div>
          ))}
        </div>
      );
      case "figures": return (
        <div key={i} style={{ display:"grid", gridTemplateColumns:"1fr auto 1fr", gap:10, alignItems:"center", marginBottom:16 }}>
          <div style={{ background:"#f0fff8", borderRadius:12, padding:"12px", textAlign:"center" }}>
            <div style={{ fontSize:10, fontWeight:700, color:"#aaa", marginBottom:6 }}>{s.label}</div>
            <div style={{ fontSize:32 }}>🐍</div>
            <div style={{ fontSize:11, fontWeight:700, color:"#2C3E50", marginTop:4 }}>Cobra Commander</div>
            <div style={{ fontSize:11, color:"#00b894", fontWeight:800 }}>$165</div>
          </div>
          <div style={{ fontSize:22, color:"#ddd", textAlign:"center" }}>⇄</div>
          <div style={{ background:"#EAF1FA", borderRadius:12, padding:"12px", textAlign:"center" }}>
            <div style={{ fontSize:10, fontWeight:700, color:"#aaa", marginBottom:6 }}>{s.label2}</div>
            <div style={{ fontSize:32 }}>🥷</div>
            <div style={{ fontSize:11, fontWeight:700, color:"#2C3E50", marginTop:4 }}>Snake Eyes</div>
            <div style={{ fontSize:11, color:"#3A7BD5", fontWeight:800 }}>$220</div>
          </div>
        </div>
      );
      case "tracking": return (
        <div key={i} style={{ background:"#f9f9f9", borderRadius:12, padding:"14px 16px", marginBottom:16 }}>
          <div style={{ fontSize:11, fontWeight:700, color:"#aaa", marginBottom:8, letterSpacing:0.8 }}>TRACKING NUMBER</div>
          <div style={{ fontFamily:"monospace", fontSize:13, fontWeight:700, color:"#2C3E50", marginBottom:12, wordBreak:"break-all" }}>{s.number}</div>
          <div style={{ display:"flex", gap:10, alignItems:"center" }}>
            <div style={{ width:10, height:10, borderRadius:"50%", background:accentColor, flexShrink:0 }} />
            <div>
              <div style={{ fontSize:12, fontWeight:700, color:"#2C3E50" }}>{s.status}</div>
              <div style={{ fontSize:11, color:"#aaa" }}>{s.location} · {s.date}</div>
            </div>
          </div>
        </div>
      );
      case "countdown": return (
        <div key={i} style={{ background:"#fff8e6", border:"2px solid #f9ca24", borderRadius:12, padding:"16px", textAlign:"center", marginBottom:16 }}>
          <div style={{ fontSize:28, marginBottom:6 }}>⏱️</div>
          <div style={{ fontWeight:800, fontSize:16, color:"#2C3E50", marginBottom:4 }}>Funds auto-release in {s.hours} hours</div>
          <div style={{ fontSize:12, color:"#888" }}>Report any problems before the window closes</div>
        </div>
      );
      case "escrow": return (
        <div key={i} style={{ background:"#EAF1FA", borderRadius:12, padding:"12px 14px", marginBottom:16, display:"flex", gap:8 }}>
          <span style={{ fontSize:16 }}>🔒</span>
          <div style={{ fontSize:12, color:"#555", lineHeight:1.5 }}>{s.text}</div>
        </div>
      );
      case "info": return (
        <div key={i} style={{ background:"#f9f9f9", borderRadius:12, padding:"12px 14px", marginBottom:16 }}>
          <div style={{ fontSize:12, color:"#555", lineHeight:1.6 }}>{s.text}</div>
        </div>
      );
      case "stars": return (
        <div key={i} style={{ textAlign:"center", padding:"16px 0", marginBottom:16 }}>
          <div style={{ display:"flex", justifyContent:"center", gap:8, marginBottom:12 }}>
            {[1,2,3,4,5].map(s=><span key={s} style={{ fontSize:36 }}>⭐</span>)}
          </div>
          <div style={{ fontSize:12, color:"#aaa" }}>Tap to rate your experience</div>
        </div>
      );
      case "cta": return (
        <div key={i} style={{ textAlign:"center", marginBottom:16 }}>
          <div style={{ background:s.color, borderRadius:14, padding:"14px 28px", display:"inline-block", color:"#fff", fontWeight:800, fontSize:14, cursor:"pointer", boxShadow:`0 4px 14px ${s.color}44` }}>{s.text}</div>
        </div>
      );
      case "footer": return (
        <div key={i} style={{ borderTop:"1px solid #E4EBF2", paddingTop:16, textAlign:"center" }}>
          <div style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:8, marginBottom:8 }}>
            <div style={{ width:28, height:28, borderRadius:8, overflow:"hidden", background:"#1a1d21" }}>
              <img src={LOGO_IMG} alt="in-HAND™" style={{ width:"100%", height:"100%", objectFit:"contain" }} />
            </div>
            <span style={{ fontWeight:900, fontSize:15, color:"#2C3E50" }}>In <span style={{ color:"#3A7BD5" }}>Hand</span></span>
          </div>
          <div style={{ fontSize:10, color:"#ccc", lineHeight:1.6 }}>
            Action Figure Exchange · noreply@inhand.app<br/>
            <span style={{ color:"#bbb", textDecoration:"underline" }}>Unsubscribe</span> · <span style={{ color:"#bbb", textDecoration:"underline" }}>Privacy Policy</span>
          </div>
        </div>
      );
      default: return null;
    }
  };

  return (
    <div>
      {/* Email chrome */}
      <div style={{ background:"#EEF2F7", borderRadius:"16px 16px 0 0", padding:"12px 16px", display:"flex", alignItems:"center", gap:10, border:"1px solid #e0e0e0", borderBottom:"none" }}>
        <div style={{ display:"flex", gap:6 }}>
          {["#ff6b6b","#f9ca24","#00b894"].map(c=><div key={c} style={{ width:12,height:12,borderRadius:"50%",background:c }} />)}
        </div>
        <div style={{ flex:1, background:"#fff", borderRadius:8, padding:"4px 12px", fontSize:11, color:"#888" }}>
          📧 {template.subject}
        </div>
      </div>

      {/* Email body */}
      <div style={{ background:"#fff", border:"1px solid #e0e0e0", borderRadius:"0 0 16px 16px", overflow:"hidden" }}>
        {/* Email header */}
        <div style={{ background:"#2C3E50", padding:"20px", textAlign:"center" }}>
          <div style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:10 }}>
            <div style={{ width:32, height:32, borderRadius:8, overflow:"hidden", background:"#1a1d21" }}>
              <img src={LOGO_IMG} alt="in-HAND™" style={{ width:"100%", height:"100%", objectFit:"contain" }} />
            </div>
            <span style={{ fontWeight:900, fontSize:18, color:"#fff" }}>In <span style={{ color:"#3A7BD5" }}>Hand</span></span>
          </div>
        </div>

        {/* Email content */}
        <div style={{ padding:"20px" }}>
          <div style={{ fontSize:11, color:"#bbb", marginBottom:16 }}>To: collector@email.com · {template.to}</div>
          {template.sections.map(renderSection)}
        </div>
      </div>
    </div>
  );
}

function EmailTemplatesScreen({ onBack }) {
  const [selected, setSelected] = useState(EMAIL_TEMPLATES[0]);

  return (
    <div style={{ flex:1, overflowY:"auto", padding:"20px 20px 90px" }}>
      <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:4 }}>
        <button onClick={onBack} style={{ background:"#E4EBF2",border:"none",borderRadius:10,padding:"6px 12px",fontSize:12,fontWeight:700,color:"#555",cursor:"pointer" }}>← Account</button>
        <div style={{ fontWeight:800, fontSize:18, color:"#2C3E50" }}>📧 Email Templates</div>
      </div>
      <div style={{ fontSize:12, color:"#bbb", marginBottom:16 }}>Reference for your dev · powered by Resend or Supabase</div>

      {/* Template selector */}
      <div style={{ display:"flex", gap:8, overflowX:"auto", paddingBottom:8, marginBottom:20 }}>
        {EMAIL_TEMPLATES.map(t=>(
          <div key={t.id} onClick={()=>setSelected(t)} style={{ flexShrink:0, background:selected.id===t.id?t.color:"#fff", border:`2px solid ${selected.id===t.id?t.color:"#E4EBF2"}`, borderRadius:14, padding:"8px 14px", cursor:"pointer", transition:"all 0.15s", display:"flex", alignItems:"center", gap:6 }}>
            <span style={{ fontSize:16 }}>{t.icon}</span>
            <div>
              <div style={{ fontSize:11, fontWeight:800, color:selected.id===t.id?"#fff":"#2C3E50", whiteSpace:"nowrap" }}>{t.trigger}</div>
              <div style={{ fontSize:9, color:selected.id===t.id?"rgba(255,255,255,0.7)":"#bbb", whiteSpace:"nowrap" }}>→ {t.to}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Dev integration note */}
      <div style={{ background:"#EAF1FA", borderRadius:14, padding:"12px 14px", marginBottom:20, display:"flex", gap:10 }}>
        <span style={{ fontSize:18 }}>⚡</span>
        <div>
          <div style={{ fontWeight:700, fontSize:12, color:"#3A7BD5" }}>Dev: wire with Resend</div>
          <div style={{ fontSize:11, color:"#888", marginTop:2, lineHeight:1.5 }}>
            <code style={{ background:"#D6E8F5", borderRadius:4, padding:"1px 5px", fontSize:10 }}>npm install resend</code> · Each trigger calls <code style={{ background:"#D6E8F5", borderRadius:4, padding:"1px 5px", fontSize:10 }}>resend.emails.send({"{"} to, subject, html {"}"} )</code> from a Supabase Edge Function. Sender: <strong>noreply@inhand.app</strong>
          </div>
        </div>
      </div>

      {/* Email preview */}
      <EmailTemplatePreview template={selected} />
    </div>
  );
}

// ─── AUTH SCREENS ─────────────────────────────────────────────────────────────
const IS_AUTH = { background:"#f7f7f7", border:"1.5px solid #DCE6F0", borderRadius:14, padding:"12px 16px", fontSize:14, fontFamily:"'Poppins',sans-serif", fontWeight:500, color:"#2C3E50", width:"100%", outline:"none" };

function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState("login");       // login | signup | signup_confirm | forgot | reset
  const [form, setForm] = useState({ email:"", password:"", username:"", avatar:"🦖" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  /** Email used for signup_confirm resend (Supabase sends confirmation link, not a mock code). */
  const [signupEmail, setSignupEmail] = useState("");
  const setF = (k,v) => { setForm(f=>({...f,[k]:v})); setError(""); setInfo(""); };

  const handleSignup = async () => {
    if (!form.email || !form.password || !form.username) { setError("All fields are required"); return; }
    if (!form.email.includes("@")) { setError("Enter a valid email address"); return; }
    if (form.password.length < 8) { setError("Password must be at least 8 characters"); return; }
    if (form.username.length < 3) { setError("Username must be at least 3 characters"); return; }
    if (!supabase) { setError("Supabase is not configured."); return; }
    setLoading(true);
    setError("");
    setInfo("");
    try {
      const { data, error: signErr } = await supabase.auth.signUp({
        email: form.email.trim(),
        password: form.password,
        options: {
          emailRedirectTo: getAuthRedirectUrl(),
          data: {
            username: form.username.trim(),
            avatar: form.avatar,
          },
        },
      });
      if (signErr) throw signErr;
      setSignupEmail(form.email.trim());
      if (data.session && data.user) {
        const profile = await ensureUserProfile(data.user);
        onAuth(profile);
        return;
      }
      setMode("signup_confirm");
    } catch (err) {
      setError(err?.message || "Sign up failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleResendSignupEmail = async () => {
    if (!supabase || !signupEmail) return;
    setLoading(true);
    setError("");
    try {
      const { error: resendErr } = await supabase.auth.resend({
        type: "signup",
        email: signupEmail,
        options: { emailRedirectTo: getAuthRedirectUrl() },
      });
      if (resendErr) throw resendErr;
      setInfo("Another confirmation email is on its way.");
    } catch (err) {
      setError(err?.message || "Could not resend email.");
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async () => {
    if (!form.email || !form.password) { setError("Enter your email and password"); return; }
    if (!form.email.includes("@")) { setError("Enter a valid email address"); return; }
    if (!supabase) { setError("Sign-in requires Supabase configuration."); return; }
    setLoading(true);
    setError("");
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: form.email,
        password: form.password,
      });
      if (error) throw error;
      // Profile + setAuthUser: parent `onAuthStateChange` only — avoids a second
      // concurrent session/read path that races the auth storage lock.
    } catch (err) {
      setError(err?.message || "Sign-in failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleForgot = async () => {
    if (!form.email.includes("@")) { setError("Enter your email address"); return; }
    if (!supabase) { setError("Supabase is not configured."); return; }
    setLoading(true);
    setError("");
    setInfo("");
    try {
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(form.email.trim(), {
        redirectTo: getAuthRedirectUrl(),
      });
      if (resetErr) throw resetErr;
      setInfo("If that email is registered, we sent a reset link. On iPhone it opens In Hand so you can set a new password.");
      setMode("reset");
    } catch (err) {
      setError(err?.message || "Could not send reset email.");
    } finally {
      setLoading(false);
    }
  };

  const Spinner = () => <div style={{ width:20,height:20,border:"3px solid rgba(255,255,255,0.3)",borderTop:"3px solid #fff",borderRadius:"50%",animation:"spin 0.8s linear infinite",display:"inline-block" }} />;

  return (
    <div className="inhand-auth-screen">
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800;900&display=swap');
        *{box-sizing:border-box;margin:0;padding:0;}
        @keyframes spin{to{transform:rotate(360deg)}}
        @keyframes fadeUp{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}
        input:focus{outline:none;border-color:#2C3E50 !important;}
      `}</style>

      {/* Logo */}
      <div className="inhand-auth-brand" style={{ textAlign:"center", marginBottom:mode==="signup"?16:24, animation:"fadeUp 0.4s ease", flexShrink:0 }}>
        <div className="inhand-auth-logo">
          <img src={LOGO_IMG} alt="in-HAND™" />
        </div>
        <div style={{ fontSize:11, color:"#bbb", fontWeight:600, marginTop:2, letterSpacing:1 }}>ACTION FIGURE EXCHANGE</div>
      </div>

      {/* Card */}
      <div style={{ background:"#fff", borderRadius:24, padding:mode==="signup"?"20px 18px":"24px 20px", width:"100%", boxShadow:"0 8px 40px rgba(0,0,0,0.08)", animation:"fadeUp 0.5s ease 0.1s both", flexShrink:0 }}>

        {/* ── LOGIN ── */}
        {mode==="login" && (
          <>
            <div style={{ fontWeight:800, fontSize:22, color:"#2C3E50", marginBottom:6 }}>Welcome back 👋</div>
            <div style={{ fontSize:13, color:"#aaa", marginBottom:24 }}>Sign in to your In Hand account</div>
            <div style={{ display:"flex", flexDirection:"column", gap:12, marginBottom:16 }}>
              <input value={form.email} onChange={e=>setF("email",e.target.value)} placeholder="Email address" type="email" style={IS_AUTH} />
              <input value={form.password} onChange={e=>setF("password",e.target.value)} placeholder="Password" type="password" style={IS_AUTH}
                onKeyDown={e=>e.key==="Enter"&&handleLogin()} />
            </div>
            {error && <div style={{ color:"#ff6b6b", fontSize:12, fontWeight:600, marginBottom:12 }}>⚠️ {error}</div>}
            {info && <div style={{ color:"#00b894", fontSize:12, fontWeight:600, marginBottom:12 }}>{info}</div>}
            <button onClick={()=>{setMode("forgot");setError("");setInfo("");}} style={{ fontSize:12, color:"#aaa", background:"none", border:"none", cursor:"pointer", marginBottom:20, padding:0, fontFamily:"'Poppins',sans-serif" }}>Forgot password?</button>
            <button onClick={handleLogin} disabled={loading} style={{ width:"100%", background:"#2C3E50", border:"none", borderRadius:14, padding:"14px", color:"#fff", fontWeight:800, fontSize:15, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:10, marginBottom:16 }}>
              {loading ? <Spinner /> : "Sign In"}
            </button>
            <div style={{ textAlign:"center", fontSize:13, color:"#aaa" }}>
              No account? <span onClick={()=>{setMode("signup");setError("");setInfo("");}} style={{ color:"#4A90D9", fontWeight:700, cursor:"pointer" }}>Sign up free</span>
            </div>
            <div style={{ marginTop:20, background:"#EAF1FA", borderRadius:12, padding:"10px 14px", fontSize:11, color:"#3A7BD5", textAlign:"center", fontWeight:600, lineHeight:1.5 }}>
              Use the email and password you registered with. New accounts get a confirmation link by email before first sign-in.
            </div>
          </>
        )}

        {/* ── SIGNUP ── */}
        {mode==="signup" && (
          <>
            <div style={{ fontWeight:800, fontSize:20, color:"#2C3E50", marginBottom:4 }}>Create account</div>
            <div style={{ fontSize:12, color:"#aaa", marginBottom:14 }}>Join the collector community</div>

            {/* Avatar picker */}
            <div style={{ marginBottom:12 }}>
              <div style={{ fontSize:10, fontWeight:700, color:"#aaa", marginBottom:6, letterSpacing:0.8 }}>PICK YOUR AVATAR</div>
              <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
                {AVATARS.map(a=>(
                  <div key={a} onClick={()=>setF("avatar",a)} style={{ width:36, height:36, borderRadius:10, background:form.avatar===a?"#2C3E50":"#EEF2F7", display:"flex", alignItems:"center", justifyContent:"center", fontSize:20, cursor:"pointer", transition:"all 0.15s", border:form.avatar===a?"2px solid #2C3E50":"2px solid transparent" }}>{a}</div>
                ))}
              </div>
            </div>

            <div style={{ display:"flex", flexDirection:"column", gap:10, marginBottom:12 }}>
              <input value={form.username} onChange={e=>setF("username",e.target.value)} placeholder="Username (e.g. RetroCollector88)" style={IS_AUTH} />
              <input value={form.email} onChange={e=>setF("email",e.target.value)} placeholder="Email address" type="email" style={IS_AUTH} />
              <input value={form.password} onChange={e=>setF("password",e.target.value)} placeholder="Password (min 8 characters)" type="password" style={IS_AUTH} />
            </div>

            {/* Terms */}
            <div style={{ background:"#f9f9f9", borderRadius:12, padding:"8px 12px", marginBottom:12, fontSize:10, color:"#888", lineHeight:1.45 }}>
              By signing up you agree to our <span style={{ color:"#3A7BD5", fontWeight:700, cursor:"pointer" }}>Terms of Service</span> and <span style={{ color:"#3A7BD5", fontWeight:700, cursor:"pointer" }}>Privacy Policy</span>. Escrow protects every deal.
            </div>

            {error && <div style={{ color:"#ff6b6b", fontSize:12, fontWeight:600, marginBottom:12 }}>⚠️ {error}</div>}
            {info && <div style={{ color:"#00b894", fontSize:12, fontWeight:600, marginBottom:12 }}>{info}</div>}
            <button onClick={handleSignup} disabled={loading} style={{ width:"100%", background:"linear-gradient(135deg,#4A90D9,#f0932b)", border:"none", borderRadius:14, padding:"14px", color:"#fff", fontWeight:800, fontSize:15, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:10, marginBottom:16, boxShadow:"0 4px 16px rgba(253,121,168,0.4)" }}>
              {loading ? <Spinner /> : "Create Account →"}
            </button>
            <div style={{ textAlign:"center", fontSize:13, color:"#aaa" }}>
              Already have one? <span onClick={()=>{setMode("login");setError("");setInfo("");}} style={{ color:"#2C3E50", fontWeight:700, cursor:"pointer" }}>Sign in</span>
            </div>
          </>
        )}

        {/* ── SIGNUP: confirm via email link (Supabase + Resend SMTP) ── */}
        {mode==="signup_confirm" && (
          <>
            <div style={{ textAlign:"center", marginBottom:20 }}>
              <div style={{ fontSize:52, marginBottom:12 }}>📧</div>
              <div style={{ fontWeight:800, fontSize:20, color:"#2C3E50", marginBottom:6 }}>Confirm your email</div>
              <div style={{ fontSize:13, color:"#aaa", lineHeight:1.6 }}>
                We sent a <strong style={{ color:"#2C3E50" }}>confirmation link</strong> to<br/>
                <strong style={{ color:"#2C3E50" }}>{signupEmail}</strong>
                <br /><br />
                Open the email and tap the link — on iPhone it should open the <strong>In Hand</strong> app directly.
                Then sign in with the password you chose.
              </div>
            </div>
            {error && <div style={{ color:"#ff6b6b", fontSize:12, fontWeight:600, marginBottom:12, textAlign:"center" }}>⚠️ {error}</div>}
            {info && <div style={{ color:"#00b894", fontSize:12, fontWeight:600, marginBottom:12, textAlign:"center" }}>{info}</div>}
            <button onClick={()=>{ setMode("login"); setError(""); setInfo(""); }} style={{ width:"100%", background:"#2C3E50", border:"none", borderRadius:14, padding:"14px", color:"#fff", fontWeight:800, fontSize:15, cursor:"pointer", marginBottom:12 }}>
              Back to sign in
            </button>
            <div style={{ textAlign:"center", marginBottom:8 }}>
              <span style={{ fontSize:12, color:"#aaa" }}>Didn’t get it? </span>
              <span onClick={handleResendSignupEmail} style={{ fontSize:12, color:"#3A7BD5", fontWeight:700, cursor:"pointer" }}>Resend email</span>
            </div>
            <div style={{ marginTop:16, background:"#f9f9f9", borderRadius:12, padding:"10px 14px", fontSize:11, color:"#888", textAlign:"center", lineHeight:1.5 }}>
              Check spam/promotions. Auth emails go through your Supabase SMTP (e.g. Resend).
            </div>
          </>
        )}

        {/* ── FORGOT PASSWORD ── */}
        {mode==="forgot" && (
          <>
            <div style={{ fontWeight:800, fontSize:22, color:"#2C3E50", marginBottom:6 }}>Reset password</div>
            <div style={{ fontSize:13, color:"#aaa", marginBottom:24 }}>Enter your email — we send a link that opens In Hand</div>
            <input value={form.email} onChange={e=>setF("email",e.target.value)} placeholder="Email address" type="email" style={{...IS_AUTH, marginBottom:16}} />
            {error && <div style={{ color:"#ff6b6b", fontSize:12, fontWeight:600, marginBottom:12 }}>⚠️ {error}</div>}
            {info && <div style={{ color:"#00b894", fontSize:12, fontWeight:600, marginBottom:12 }}>{info}</div>}
            <button onClick={handleForgot} disabled={loading} style={{ width:"100%", background:"#2C3E50", border:"none", borderRadius:14, padding:"14px", color:"#fff", fontWeight:800, fontSize:15, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:10, marginBottom:16 }}>
              {loading ? <Spinner /> : "Send reset link"}
            </button>
            <div style={{ textAlign:"center", fontSize:13, color:"#aaa" }}>
              <span onClick={()=>{setMode("login");setError("");setInfo("");}} style={{ color:"#2C3E50", fontWeight:700, cursor:"pointer" }}>← Back to login</span>
            </div>
            <div style={{ marginTop:16, fontSize:11, color:"#bbb", textAlign:"center", lineHeight:1.5 }}>
              Tap the email link on your phone — it redirects to the app so you can choose a new password.
            </div>
          </>
        )}

        {/* ── RESET PASSWORD (link in email; Supabase handles token on return) ── */}
        {mode==="reset" && (
          <>
            <div style={{ fontWeight:800, fontSize:22, color:"#2C3E50", marginBottom:6 }}>Check your email</div>
            <div style={{ fontSize:13, color:"#aaa", marginBottom:20, lineHeight:1.6 }}>
              We sent a <strong style={{ color:"#2C3E50" }}>reset link</strong> to your inbox. Open it on this device — it should open <strong style={{ color:"#2C3E50" }}>In Hand</strong> so you can set a new password, then sign in.
            </div>
            {error && <div style={{ color:"#ff6b6b", fontSize:12, fontWeight:600, marginBottom:12 }}>⚠️ {error}</div>}
            <button onClick={()=>{ setMode("login"); setError(""); setInfo(""); }} style={{ width:"100%", background:"#2C3E50", border:"none", borderRadius:14, padding:"14px", color:"#fff", fontWeight:800, fontSize:15, cursor:"pointer", marginBottom:16 }}>
              Back to sign in
            </button>
          </>
        )}
      </div>

      {/* Footer */}
      <div style={{ marginTop:16, marginBottom:8, fontSize:11, color:"#ccc", textAlign:"center", lineHeight:1.6, flexShrink:0 }}>
        🔒 Your data is encrypted and protected<br/>
        All payments secured by Stripe escrow
      </div>
    </div>
  );
}

// ─── SHARE MODAL ─────────────────────────────────────────────────────────────
function ShareModal({ card, owner, onClose, onOpenListingVideo }) {
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(null);
  const { from } = lc(card.line);
  const conditionText = condLabel(card.isNew);
  const shareUrl = getListingShareUrl(card.id);
  const shareText = `🔥 ${card.name} — ${conditionText} — $${card.value}\nAvailable on In Hand, the action figure exchange.\n${shareUrl}`;

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(shareUrl); } catch {}
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  };

  const shareToApp = (platform) => {
    const et = encodeURIComponent(shareText), eu = encodeURIComponent(shareUrl);
    const urls = { twitter:`https://twitter.com/intent/tweet?text=${et}`, reddit:`https://reddit.com/submit?url=${eu}&title=${encodeURIComponent(card.name)}`, facebook:`https://www.facebook.com/sharer/sharer.php?u=${eu}`, whatsapp:`https://wa.me/?text=${et}` };
    if (urls[platform]) window.open(urls[platform], "_blank");
    setShared(platform); setTimeout(() => setShared(null), 1500);
  };

  const nativeShare = async () => {
    const blurb = `🔥 ${card.name} — ${conditionText} — $${card.value}\nAvailable on In Hand, the action figure exchange.`;
    if (navigator.share) {
      try {
        await navigator.share({ title: card.name, text: blurb, url: shareUrl });
      } catch {
        /* cancelled */
      }
    } else {
      copyLink();
    }
  };

  const PLATFORMS = [
    { id:"whatsapp", label:"WhatsApp",   icon:"💬", bg:"#25D366", color:"#fff" },
    { id:"reddit",   label:"Reddit",     icon:"🤖", bg:"#FF4500", color:"#fff" },
    { id:"twitter",  label:"X / Twitter",icon:"✖", bg:"#000",    color:"#fff" },
    { id:"facebook", label:"Facebook",   icon:"📘", bg:"#1877F2", color:"#fff" },
  ];

  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 44px",width:"100%",maxWidth:430 }}>
        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20 }}>
          <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>Share Listing</div>
          <button onClick={onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
        </div>

        {/* Listing preview */}
        <div style={{ background:"#f9f9f9",borderRadius:18,padding:"14px",marginBottom:20,display:"flex",gap:12,alignItems:"center" }}>
          <FigureImage card={card} size={56} borderRadius={14} onVideoOpen={onOpenListingVideo} />
          <div style={{ flex:1,minWidth:0 }}>
            <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50",lineHeight:1.2 }}>{card.name}</div>
            <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>{card.line}</div>
            <div style={{ display:"flex",gap:6,marginTop:5,alignItems:"center" }}>
              <span style={{ fontSize:10,fontWeight:800,background:condBg(card.isNew),color:condColor(card.isNew),borderRadius:6,padding:"2px 7px" }}>{conditionText}</span>
              <span style={{ fontWeight:800,fontSize:13,color:from }}>${card.value}</span>
            </div>
          </div>
          {owner && (
            <div style={{ textAlign:"center", flexShrink:0 }}>
              <div style={{ fontSize:22 }}>{owner.avatar}</div>
              <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:3, marginTop:2 }}>
                <div style={{ fontSize:9, color:"#bbb", fontWeight:700 }}>{owner.username.split("_")[0]}</div>
                {owner.verified && <VerifiedInHandBadge compact />}
              </div>
            </div>
          )}
        </div>

        {/* Native share */}
        <button onClick={nativeShare} style={{ width:"100%",background:"#2C3E50",border:"none",borderRadius:14,padding:"13px",color:"#fff",fontWeight:800,fontSize:14,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",gap:10,marginBottom:16,boxShadow:"0 4px 14px rgba(26,26,46,0.25)" }}>
          <span style={{ fontSize:18 }}>↗️</span> Share via…
        </button>

        {/* Platform grid */}
        <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr 1fr 1fr",gap:10,marginBottom:16 }}>
          {PLATFORMS.map(p=>(
            <button key={p.id} onClick={()=>shareToApp(p.id)} style={{ background:shared===p.id?"#f0fff8":p.bg,border:"none",borderRadius:14,padding:"12px 6px",cursor:"pointer",display:"flex",flexDirection:"column",alignItems:"center",gap:5,transition:"all 0.15s" }}>
              <span style={{ fontSize:22 }}>{shared===p.id?"✓":p.icon}</span>
              <span style={{ fontSize:9,fontWeight:700,color:shared===p.id?"#00b894":p.color,textAlign:"center",lineHeight:1.2 }}>{p.label}</span>
            </button>
          ))}
        </div>

        {/* Copy link row */}
        <div style={{ background:"#EEF2F7",borderRadius:14,padding:"12px 14px",display:"flex",alignItems:"center",gap:10,marginBottom:12 }}>
          <span style={{ fontSize:16 }}>🔗</span>
          <span style={{ flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",fontSize:11,color:"#888",fontFamily:"monospace" }}>{shareUrl}</span>
          <button onClick={copyLink} style={{ background:copied?"#00b894":"#2C3E50",border:"none",borderRadius:8,padding:"6px 14px",color:"#fff",fontWeight:700,fontSize:11,cursor:"pointer",flexShrink:0,transition:"background 0.2s" }}>{copied?"✓ Copied":"Copy"}</button>
        </div>

        {/* Share text preview */}
        <div style={{ background:"#f9f9f9",borderRadius:12,padding:"10px 14px",marginBottom:10 }}>
          <div style={{ fontSize:10,fontWeight:700,color:"#aaa",marginBottom:5,letterSpacing:0.8 }}>SHARE TEXT</div>
          <div style={{ fontSize:11,color:"#555",lineHeight:1.6,whiteSpace:"pre-line" }}>{shareText}</div>
        </div>

        <div style={{ fontSize:10,color:"#ccc",textAlign:"center" }}>
          📸 Instagram: tap "Share via…" on mobile or copy the link and paste in your story
        </div>
      </div>
    </div>
  );
}

// ─── EDIT PROFILE MODAL ───────────────────────────────────────────────────────
function EditProfileModal({ user, initialTab = "profile", onSave, onExportData, onDeactivate, onDeleteAccount, onClose }) {
  const [form, setForm] = useState({
    username:  user.username  || "",
    avatar:    user.avatar    || "🦖",
    location:  user.location  || "",
    wishlist:  user.wishlist?.join(", ") || "",
  });
  const [tab, setTab] = useState(initialTab);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  const setF = (k,v) => setForm(f=>({...f,[k]:v}));

  const handleSave = () => {
    if (!form.username.trim()) return;
    onSave({
      username: form.username.trim(),
      avatar:   form.avatar,
      location: form.location.trim(),
      wishlist: form.wishlist.split(",").map(t=>t.trim().toLowerCase()).filter(Boolean),
    });
    onClose();
  };

  const TABS = [
    { id:"profile",  label:"Profile"  },
    { id:"avatar",   label:"Avatar"   },
    { id:"wishlist", label:"Wishlist" },
    { id:"danger",   label:"⚠️ Account" },
  ];

  return (
    <div className="inhand-sheet-backdrop" style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:700,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
      <div className="inhand-sheet" style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 44px",width:"100%",maxWidth:430,maxHeight:"90vh",overflowY:"auto" }}>

        {/* Header */}
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:20 }}>
          <div>
            <div style={{ fontWeight:800, fontSize:18, color:"#2C3E50" }}>Edit Account</div>
            {user?.verified && (
              <div style={{ marginTop:8 }}>
                <VerifiedInHandBadge />
              </div>
            )}
          </div>
          <button onClick={onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
        </div>

        {/* Sub-tabs */}
        <div style={{ display:"flex",background:"#DCE6F0",borderRadius:12,padding:4,gap:2,marginBottom:20 }}>
          {TABS.map(t=>(
            <button key={t.id} onClick={()=>setTab(t.id)} style={{ flex:1,background:tab===t.id?"#fff":"transparent",border:"none",borderRadius:8,padding:"7px 2px",fontSize:10,fontWeight:tab===t.id?800:600,color:tab===t.id?t.id==="danger"?"#ff6b6b":"#2C3E50":"#aaa",cursor:"pointer",transition:"all 0.15s" }}>{t.label}</button>
          ))}
        </div>

        {/* ── PROFILE TAB ── */}
        {tab==="profile" && (
          <div style={{ display:"flex",flexDirection:"column",gap:12 }}>
            {/* Preview */}
            <div style={{ background:"#f9f9f9",borderRadius:16,padding:"16px",display:"flex",alignItems:"center",gap:14,marginBottom:4 }}>
              <div style={{ width:54,height:54,borderRadius:"50%",background:"#2C3E50",display:"flex",alignItems:"center",justifyContent:"center",fontSize:30,flexShrink:0 }}>{form.avatar}</div>
              <div>
                <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
                  <div style={{ fontWeight:800,fontSize:16,color:"#2C3E50" }}>{form.username||"Your name"}</div>
                  {user?.verified && <VerifiedInHandBadge compact />}
                </div>
                <div style={{ fontSize:12,color:"#aaa",marginTop:2 }}>{form.location||"Location not set"}</div>
              </div>
            </div>
            <div>
              <div style={{ fontSize:11,fontWeight:700,color:"#aaa",marginBottom:6,letterSpacing:0.8 }}>USERNAME</div>
              <input value={form.username} onChange={e=>setF("username",e.target.value)} placeholder="Username *" style={IS} />
              <div style={{ fontSize:10,color:"#ccc",marginTop:4 }}>Changing your username may affect your profile link</div>
            </div>
            <div>
              <div style={{ fontSize:11,fontWeight:700,color:"#aaa",marginBottom:6,letterSpacing:0.8 }}>LOCATION</div>
              <input value={form.location} onChange={e=>setF("location",e.target.value)} placeholder="e.g. Brooklyn, NY" style={IS} />
            </div>
            <Btn onClick={handleSave} style={{ background:"#2C3E50",color:"#fff",width:"100%",marginTop:8 }}>Save Changes</Btn>
          </div>
        )}

        {/* ── AVATAR TAB ── */}
        {tab==="avatar" && (
          <div>
            <div style={{ fontSize:13,color:"#888",marginBottom:16,textAlign:"center" }}>Choose your collector avatar</div>
            <div style={{ display:"flex",flexWrap:"wrap",gap:10,justifyContent:"center",marginBottom:20 }}>
              {AVATARS.map(a=>(
                <div key={a} onClick={()=>setF("avatar",a)} style={{ width:52,height:52,borderRadius:14,background:form.avatar===a?"#2C3E50":"#EEF2F7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:28,cursor:"pointer",transition:"all 0.15s",boxShadow:form.avatar===a?"0 4px 12px rgba(26,26,46,0.3)":"none",transform:form.avatar===a?"scale(1.1)":"scale(1)" }}>{a}</div>
              ))}
            </div>
            <div style={{ background:"#f9f9f9",borderRadius:14,padding:"14px",textAlign:"center",marginBottom:16 }}>
              <div style={{ fontSize:48,marginBottom:8 }}>{form.avatar}</div>
              <div style={{ fontSize:12,color:"#aaa" }}>Your selected avatar</div>
            </div>
            <Btn onClick={handleSave} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Save Avatar</Btn>
          </div>
        )}

        {/* ── WISHLIST TAB ── */}
        {tab==="wishlist" && (
          <div>
            <div style={{ background:"#EAF1FA",borderRadius:14,padding:"12px 14px",marginBottom:16,display:"flex",gap:8 }}>
              <span style={{ fontSize:16 }}>💡</span>
              <div style={{ fontSize:12,color:"#3A7BD5",lineHeight:1.5 }}>
                Wishlist tags are used by the matching algorithm. You'll get notified when a figure matching your tags is listed.
              </div>
            </div>
            <div style={{ fontSize:11,fontWeight:700,color:"#aaa",marginBottom:8,letterSpacing:0.8 }}>YOUR WISHLIST TAGS</div>
            <textarea
              value={form.wishlist}
              onChange={e=>setF("wishlist",e.target.value)}
              placeholder="vintage, hasbro, G.I. Joe, starwars, tmnt, motu…"
              rows={3}
              style={{...IS,resize:"none",lineHeight:1.5,marginBottom:10}}
            />
            {/* Tag preview */}
            {form.wishlist && (
              <div style={{ display:"flex",gap:6,flexWrap:"wrap",marginBottom:16 }}>
                {form.wishlist.split(",").map(t=>t.trim().toLowerCase()).filter(Boolean).map((t,i)=>(
                  <span key={i} style={{ fontSize:11,background:"#EAF1FA",color:"#3A7BD5",borderRadius:20,padding:"4px 12px",fontWeight:700,border:"1.5px solid #DCE6F0" }}>#{t}</span>
                ))}
              </div>
            )}
            {/* Suggested tags */}
            <div style={{ fontSize:11,fontWeight:700,color:"#aaa",marginBottom:8 }}>POPULAR TAGS</div>
            <div style={{ display:"flex",gap:6,flexWrap:"wrap",marginBottom:20 }}>
              {["vintage","hasbro","kenner","G.I. Joe","starwars","tmnt","motu","transformers","playmates","rare","boxed","complete"].map(tag=>{
                const already = form.wishlist.toLowerCase().includes(tag);
                return (
                  <button key={tag} onClick={()=>{ if(!already) setF("wishlist", form.wishlist ? form.wishlist+", "+tag : tag); }} style={{ background:already?"#2C3E50":"#EEF2F7",border:"none",borderRadius:20,padding:"5px 12px",fontSize:11,fontWeight:700,color:already?"#fff":"#888",cursor:already?"default":"pointer" }}>
                    {already?"✓ ":""}{tag}
                  </button>
                );
              })}
            </div>
            <Btn onClick={handleSave} style={{ background:"#2C3E50",color:"#fff",width:"100%" }}>Save Wishlist</Btn>
          </div>
        )}

        {/* ── DANGER ZONE ── */}
        {tab==="danger" && (
          <div>
            <div style={{ background:"#fff0f0",border:"2px solid #ff6b6b",borderRadius:16,padding:"16px",marginBottom:16 }}>
              <div style={{ fontWeight:800,fontSize:14,color:"#ff6b6b",marginBottom:8 }}>⚠️ Danger Zone</div>
              <div style={{ fontSize:12,color:"#888",lineHeight:1.6 }}>These actions are permanent. Please be sure before proceeding.</div>
            </div>

            {/* Deactivate */}
            <div style={{ background:"#fff",borderRadius:16,padding:"16px",border:"1px solid #E4EBF2",marginBottom:10 }}>
              <div style={{ fontWeight:700,fontSize:14,color:"#2C3E50",marginBottom:4 }}>Deactivate Account</div>
              <div style={{ fontSize:12,color:"#aaa",marginBottom:12 }}>Your listings will be hidden but your account data is preserved. You can reactivate anytime.</div>
              <button type="button" onClick={() => { onDeactivate?.(); onClose(); }} style={{ background:"#fff8e6",border:"2px solid #f9ca24",borderRadius:10,padding:"9px 18px",fontSize:12,fontWeight:700,color:"#f0932b",cursor:"pointer" }}>Deactivate</button>
            </div>

            {/* Delete */}
            <div style={{ background:"#fff",borderRadius:16,padding:"16px",border:"1px solid #E4EBF2",marginBottom:10 }}>
              <div style={{ fontWeight:700,fontSize:14,color:"#ff6b6b",marginBottom:4 }}>Delete Account</div>
              <div style={{ fontSize:12,color:"#aaa",marginBottom:12 }}>Permanently deletes your account, all listings, and transaction history. This cannot be undone.</div>
              <button type="button" onClick={() => { if (window.confirm("Permanently delete your account and all listings? This cannot be undone.")) { onDeleteAccount?.(); onClose(); } }} style={{ background:"#fff0f0",border:"2px solid #ff6b6b",borderRadius:10,padding:"9px 18px",fontSize:12,fontWeight:700,color:"#ff6b6b",cursor:"pointer" }}>Delete Account</button>
            </div>

            {/* Export data */}
            <div style={{ background:"#fff",borderRadius:16,padding:"16px",border:"1px solid #E4EBF2" }}>
              <div style={{ fontWeight:700,fontSize:14,color:"#2C3E50",marginBottom:4 }}>Export My Data</div>
              <div style={{ fontSize:12,color:"#aaa",marginBottom:12 }}>Download a copy of all your data — listings, transactions, messages, and ratings.</div>
              <button type="button" onClick={() => { onExportData?.(); }} style={{ background:"#EAF1FA",border:"2px solid #3A7BD5",borderRadius:10,padding:"9px 18px",fontSize:12,fontWeight:700,color:"#3A7BD5",cursor:"pointer" }}>📥 Export Data</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── NOTIFICATION CENTER ──────────────────────────────────────────────────────
function NotificationCenter({ notifications, onMarkRead, onMarkAllRead, onClose, onNavigate }) {
  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",zIndex:800,display:"flex",justifyContent:"flex-end" }} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{ background:"#EEF2F7",width:"88%",maxWidth:380,height:"100%",display:"flex",flexDirection:"column",boxShadow:"-8px 0 40px rgba(0,0,0,0.15)" }}>

        {/* Header */}
        <div style={{ background:"#fff",borderBottom:"1px solid #E4EBF2",padding:"20px 20px 14px",display:"flex",alignItems:"center",justifyContent:"space-between" }}>
          <div>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>Notifications 🔔</div>
            <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>{notifications.filter(n=>!n.read).length} unread</div>
          </div>
          <div style={{ display:"flex",gap:8 }}>
            {notifications.some(n=>!n.read) && (
              <button onClick={onMarkAllRead} style={{ background:"#EAF1FA",border:"none",borderRadius:10,padding:"6px 12px",fontSize:11,fontWeight:700,color:"#3A7BD5",cursor:"pointer" }}>All read</button>
            )}
            <button onClick={onClose} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
          </div>
        </div>


        {/* Notification list */}
        <div style={{ flex:1,overflowY:"auto",padding:"12px 16px 40px" }}>
          {notifications.length === 0 ? (
            <div style={{ textAlign:"center",padding:"60px 0" }}>
              <div style={{ fontSize:48,marginBottom:14 }}>🔔</div>
              <div style={{ fontWeight:700,fontSize:15,color:"#bbb" }}>All caught up!</div>
              <div style={{ fontSize:12,color:"#ccc",marginTop:4 }}>New activity will appear here</div>
            </div>
          ) : notifications.map(n => {
            const nt = NOTIF_TYPES[n.type] || { icon:"🔔",color:"#aaa",label:"Notification" };
            return (
              <div key={n.id}
                onClick={()=>{ onMarkRead(n.id); onNavigate(n.link); onClose(); }}
                style={{ background:n.read?"#fff":"#fff",borderRadius:16,padding:"12px 14px",marginBottom:10,boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:`1px solid ${n.read?"#E4EBF2":nt.color+"33"}`,cursor:"pointer",display:"flex",gap:12,alignItems:"flex-start",transition:"all 0.15s",position:"relative" }}
                onMouseEnter={e=>e.currentTarget.style.transform="translateX(-2px)"}
                onMouseLeave={e=>e.currentTarget.style.transform="translateX(0)"}
              >
                {/* Unread dot */}
                {!n.read && <div style={{ position:"absolute",top:12,right:12,width:8,height:8,borderRadius:"50%",background:nt.color }} />}

                {/* Icon */}
                <div style={{ width:40,height:40,borderRadius:12,background:`${nt.color}15`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:20,flexShrink:0 }}>{nt.icon}</div>

                {/* Content */}
                <div style={{ flex:1,minWidth:0 }}>
                  <div style={{ fontWeight:n.read?600:800,fontSize:13,color:"#2C3E50",marginBottom:3 }}>{n.title}</div>
                  <div style={{ fontSize:11,color:"#888",lineHeight:1.4 }}>{n.body}</div>
                  <div style={{ fontSize:10,color:"#ccc",marginTop:5 }}>{n.ts}</div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Notification settings */}
        <div style={{ borderTop:"1px solid #E4EBF2",padding:"14px 20px",background:"#fff" }}>
          <div style={{ fontWeight:700,fontSize:12,color:"#aaa",marginBottom:10,letterSpacing:0.8 }}>NOTIFICATION SETTINGS</div>
          <div style={{ display:"flex",flexDirection:"column",gap:8 }}>
            {Object.entries(NOTIF_TYPES).map(([key,nt])=>(
              <div key={key} style={{ display:"flex",alignItems:"center",justifyContent:"space-between" }}>
                <div style={{ display:"flex",alignItems:"center",gap:8 }}>
                  <span style={{ fontSize:16 }}>{nt.icon}</span>
                  <span style={{ fontSize:12,color:"#555",fontWeight:500 }}>{nt.label}</span>
                </div>
                <div style={{ width:36,height:20,borderRadius:10,background:nt.color,display:"flex",alignItems:"center",padding:"0 3px",cursor:"pointer",justifyContent:"flex-end" }}>
                  <div style={{ width:14,height:14,borderRadius:"50%",background:"#fff" }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── ONBOARDING ───────────────────────────────────────────────────────────────
const ONBOARDING_SLIDES = [
  {
    kicker: "Collection",
    title: "Build your vault",
    body: "Catalog figures with photos, condition, and value. Keep inventory, sale, and trade listings in one place.",
    cta: "Continue",
  },
  {
    kicker: "Matching",
    title: "Trade with better fit",
    body: "Review collector listings by line, value, and wishlist overlap before you propose a trade.",
    cta: "Continue",
  },
  {
    kicker: "Protection",
    title: "Escrow-backed deals",
    body: "Purchases stay in escrow until delivery is confirmed. Disputes pause release when something goes wrong.",
    cta: "Continue",
  },
  {
    kicker: "Alerts",
    title: "Catch listings early",
    body: "Wishlist tags surface new matches as soon as relevant figures are listed.",
    cta: "Enter marketplace",
    last: true,
  },
];

function OnboardingScreen({ onComplete }) {
  const [slide, setSlide] = useState(0);
  const s = ONBOARDING_SLIDES[slide];

  return (
    <div className="inhand-onboarding">
      <div style={{ padding:"20px 24px 0", display:"flex", justifyContent:"space-between", alignItems:"center" }}>
        <div className="inhand-brand-logo" style={{ width:52, height:52 }}>
          <img src={LOGO_IMG} alt="in-HAND™" />
        </div>
        <button type="button" onClick={onComplete} className="inhand-onboarding-cta" style={{ width:"auto", padding:"8px 14px", fontSize:12 }}>Skip</button>
      </div>

      <div key={slide} className="inhand-onboarding-body">
        <p className="inhand-onboarding-kicker">{s.kicker}</p>
        <h1 className="inhand-onboarding-title">{s.title}</h1>
        <p className="inhand-onboarding-copy">{s.body}</p>
      </div>

      <div className="inhand-onboarding-footer">
        <div className="inhand-onboarding-dots">
          {ONBOARDING_SLIDES.map((_, i) => (
            <button key={i} type="button" onClick={() => setSlide(i)} data-active={i === slide ? "true" : "false"} aria-label={`Go to slide ${i + 1}`} />
          ))}
        </div>
        <button type="button" className="inhand-onboarding-cta" onClick={() => (s.last ? onComplete() : setSlide((i) => i + 1))}>
          {s.cta}
        </button>
      </div>
    </div>
  );
}

export default function InHand() {
  const [onboardingDone, setOnboardingDone] = useState(false);
  const [authUser, setAuthUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(!!supabase);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryPw, setRecoveryPw] = useState({ a: "", b: "" });
  const [recoveryErr, setRecoveryErr] = useState("");
  const [recoveryBusy, setRecoveryBusy] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !supabase) return undefined;
    const syncRecovery = (url = window.location.href) => {
      if (isPasswordRecoveryUrl(url) || window.location.hash.includes("type=recovery")) {
        setRecoveryOpen(true);
      }
    };
    const completeAuthFromUrl = async () => {
      const href = window.location.href;
      const listingId = parseListingIdFromUrl(window.location.pathname);
      if (listingId) {
        try {
          sessionStorage.setItem("inhand-pending-listing", listingId);
        } catch {
          /* ignore */
        }
        if (!Capacitor.isNativePlatform()) {
          tryOpenListingInApp(listingId);
        }
      }
      const recovery = isPasswordRecoveryUrl(href);
      if (href.includes("access_token=") || href.includes("code=") || href.includes("/auth/callback") || recovery) {
        const ok = await handleSupabaseAuthDeepLink(href, supabase);
        if (ok && recovery) setRecoveryOpen(true);
        if (ok && !recovery) {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
      }
      syncRecovery(href);
    };
    completeAuthFromUrl();
    const onHash = () => syncRecovery();
    const onAuthComplete = (e) => {
      if (e?.detail?.recovery) setRecoveryOpen(true);
      else syncRecovery();
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("inhand:auth-complete", onAuthComplete);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("inhand:auth-complete", onAuthComplete);
    };
  }, []);

  useEffect(() => {
    async function init() {
      try {
        const r = await window.storage?.get?.("inhand-onboarded");
        if (r) setOnboardingDone(true);
      } catch {
        /* ignore */
      }
    }
    init();
  }, []);

  // Logged-in users skip intro and never see it again
  useEffect(() => {
    if (!authUser) return;
    setOnboardingDone(true);
    try {
      window.storage?.set?.("inhand-onboarded", "1");
    } catch {
      /* ignore */
    }
  }, [authUser]);

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return undefined;
    }

    let cancelled = false;
    let bootstrapped = false;

    const applySession = async (session) => {
      if (cancelled) return;
      if (!session?.user) {
        setAuthUser(null);
        setAuthLoading(false);
        return;
      }
      try {
        // Never await heavy work inside the auth callback path without a timeout —
        // iOS cold start can hang here until the app is backgrounded.
        const profile = await Promise.race([
          ensureUserProfile(session.user),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("profile timeout")), 4500),
          ),
        ]);
        if (!cancelled && profile) setAuthUser(profile);
      } catch (err) {
        console.warn("In Hand: profile sync slow/failed, using auth fallback", err);
        if (!cancelled) setAuthUser(profileFromAuthUser(session.user));
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    };

    // Explicit cold-start read — do not rely only on onAuthStateChange
    (async () => {
      try {
        const profile = await resolveAuthBootstrap(4500);
        if (cancelled) return;
        bootstrapped = true;
        if (profile) setAuthUser(profile);
        else setAuthUser(null);
      } catch (err) {
        console.error("In Hand: auth bootstrap failed", err);
        if (!cancelled) setAuthUser(null);
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    })();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      // INITIAL_SESSION is covered by resolveAuthBootstrap; still handle sign-in/out/token refresh
      if (event === "INITIAL_SESSION" && bootstrapped) return;
      // Defer so we never block the auth client lock
      setTimeout(() => {
        void applySession(session);
      }, 0);
    });

    // Hard ceiling — never leave users on "Loading your account…" forever
    const safety = setTimeout(() => {
      if (!cancelled) setAuthLoading(false);
    }, 7000);

    const onResume = () => {
      supabase.auth.getSession().then(({ data: { session } }) => {
        if (session?.user) void applySession(session);
        else if (!cancelled) setAuthLoading(false);
      }).catch(() => {
        if (!cancelled) setAuthLoading(false);
      });
    };

    window.addEventListener("inhand:app-resume", onResume);
    const onVisible = () => {
      if (document.visibilityState === "visible") onResume();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      clearTimeout(safety);
      subscription.unsubscribe();
      window.removeEventListener("inhand:app-resume", onResume);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const completeOnboarding = async () => {
    setOnboardingDone(true);
    try {
      await window.storage?.set?.("inhand-onboarded", "1");
    } catch {
      /* ignore */
    }
  };

  const handleSignOut = async () => {
    setAuthUser(null);
    if (supabase) {
      try { await supabase.auth.signOut(); } catch {}
    }
  };

  const submitRecoveryPassword = async () => {
    if (!supabase) return;
    setRecoveryErr("");
    if ((recoveryPw.a || "").length < 8) {
      setRecoveryErr("Password must be at least 8 characters.");
      return;
    }
    if (recoveryPw.a !== recoveryPw.b) {
      setRecoveryErr("Passwords do not match.");
      return;
    }
    setRecoveryBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: recoveryPw.a });
      if (error) throw error;
      window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
      setRecoveryOpen(false);
      setRecoveryPw({ a: "", b: "" });
    } catch (e) {
      setRecoveryErr(e?.message || "Could not update password.");
    } finally {
      setRecoveryBusy(false);
    }
  };

  // Resolve session before intro so logged-in users go straight in
  if (authLoading) return <div className="inhand-loading">Loading your account...</div>;
  if (!onboardingDone && !authUser) return <OnboardingScreen onComplete={completeOnboarding} />;
  if (!supabase) {
    return (
      <div className="inhand-config-required">
        <div>
          <h1>Configuration required</h1>
          <p>Add your Supabase URL and anon key in the deployment environment before using In Hand.</p>
        </div>
      </div>
    );
  }
  if (recoveryOpen) {
    return (
      <div style={{ minHeight: "100vh", background: "#EEF2F7", display: "flex", alignItems: "center", justifyContent: "center", padding: 20, fontFamily: "'Poppins',sans-serif" }}>
        <div style={{ background: "#fff", borderRadius: 20, padding: 28, maxWidth: 400, width: "100%", boxShadow: "0 8px 40px rgba(0,0,0,0.08)" }}>
          <div style={{ fontWeight: 800, fontSize: 20, color: "#2C3E50", marginBottom: 8 }}>Set new password</div>
          <div style={{ fontSize: 13, color: "#aaa", marginBottom: 20 }}>You opened a password recovery link. Choose a new password, then sign in as usual.</div>
          <input type="password" placeholder="New password" value={recoveryPw.a} onChange={(e) => setRecoveryPw((p) => ({ ...p, a: e.target.value }))} style={{ ...IS_AUTH, marginBottom: 10 }} />
          <input type="password" placeholder="Confirm password" value={recoveryPw.b} onChange={(e) => setRecoveryPw((p) => ({ ...p, b: e.target.value }))} style={{ ...IS_AUTH, marginBottom: 12 }} />
          {recoveryErr && <div style={{ color: "#ff6b6b", fontSize: 12, fontWeight: 600, marginBottom: 12 }}>{recoveryErr}</div>}
          <button type="button" disabled={recoveryBusy} onClick={submitRecoveryPassword} style={{ width: "100%", background: "#2C3E50", border: "none", borderRadius: 14, padding: "14px", color: "#fff", fontWeight: 800, fontSize: 15, cursor: "pointer" }}>
            {recoveryBusy ? "Saving…" : "Update password"}
          </button>
        </div>
      </div>
    );
  }
  if (!authUser) return <AuthScreen onAuth={setAuthUser} />;
  return <AppShell onSignOut={handleSignOut} authUser={authUser} />;
}

function AppShell({ onSignOut, authUser }) {
  const activeUserId = authUser?.id || DEFAULT_USER_ID;
  const [db, setDb] = useState(() => (supabase ? EMPTY_DB : { users:SEED_USERS, cards:SEED_CARDS, transactions:SEED_TRANSACTIONS, shipments:SEED_SHIPMENTS, disputes:SEED_DISPUTES, ratings:SEED_RATINGS, messages:SEED_MESSAGES, notifications:SEED_NOTIFICATIONS, tradeProposals: [] }));
  const dbRef = useRef(db);
  useEffect(() => {
    dbRef.current = db;
  }, [db]);
  const [dbLoaded, setDbLoaded] = useState(false);
  const [tab, setTab] = useState("account");
  const [uspsRates, setUspsRates] = useState(() => getCachedShippingRates() || DEFAULT_USPS_RATES);
  const [ratesSaving, setRatesSaving] = useState(false);
  useEffect(() => {
    const onNavigate = (e) => {
      const next = e?.detail?.tab;
      if (next && ALL_NAV_TABS.has(next)) setTab(next);
    };
    window.addEventListener("inhand:navigate", onNavigate);
    return () => window.removeEventListener("inhand:navigate", onNavigate);
  }, []);
  const [viewMode, setViewMode] = useState("list");
  const [search, setSearch] = useState("");
  const [lineFilter, setLineFilter] = useState("All");
  const [brandFilter, setBrandFilter] = useState("All");
  const [typeFilter, setTypeFilter] = useState("all");
  const [sortBy, setSortBy] = useState("match");
  const [detailListing, setDetailListing] = useState(null);
  const [counterTopupFor, setCounterTopupFor] = useState(null);
  const [toast, setToast] = useState(null);
  const [showAddCard, setShowAddCard] = useState(false);
  const [editingCard, setEditingCard] = useState(null);
  const [showAddUser, setShowAddUser] = useState(false);
  const [checkoutCard, setCheckoutCard] = useState(null);
  const [paymentSheet, setPaymentSheet] = useState(null); // { mode: 'purchase'|'trade_fee'|'topup'|'label_trade_fee', ... }
  const [setupPaymentModal, setSetupPaymentModal] = useState(null); // { reason, onReady } | null
  const [showInstantPayoutCard, setShowInstantPayoutCard] = useState(false);
  const [pendingAcceptProposal, setPendingAcceptProposal] = useState(null);
  const [trackingModal, setTrackingModal] = useState(null);
  const [addTrackingFor, setAddTrackingFor] = useState(null);
  const [tradeGuide, setTradeGuide] = useState(null); // { proposal } after accept
  const [marketModal, setMarketModal] = useState(null);
  const [showAddressModal, setShowAddressModal] = useState(false);
  const [disputeModal, setDisputeModal] = useState(null);
  const [ratingModal, setRatingModal] = useState(null);
  const [activeThread, setActiveThread] = useState(null);
  useEffect(() => {
    const inChat = tab === "messages" && activeThread;
    document.documentElement.classList.toggle("inhand-chat-active", !!inChat);
    return () => document.documentElement.classList.remove("inhand-chat-active");
  }, [tab, activeThread]);
  const [adminView, setAdminView] = useState("users");
  const [photoViewer, setPhotoViewer] = useState(null);
  const [listingVideoModal, setListingVideoModal] = useState(null);
  const [vaultVideoDraft, setVaultVideoDraft] = useState("");
  const [editingPhotos, setEditingPhotos] = useState(null);
  const [shareCard, setShareCard] = useState(null);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showEditProfile, setShowEditProfile] = useState(false);
  const [editProfileTab, setEditProfileTab] = useState("profile");
  const ratingsSectionRef = useRef(null);
  const tradeShipBackfillRef = useRef(new Set());
  const [showPackagingGuide, setShowPackagingGuide] = useState(false);
  const [vaultFilter, setVaultFilter] = useState("all");
  const [tradesView, setTradesView] = useState("proposals");

  const myNotifications = (db.notifications||[]);
  const unreadNotifCount = myNotifications.filter(n=>!n.read).length;

  const markAllRead = async () => {
    if (supabase) {
      const { error } = await markAllNotificationsRead(activeUserId);
      if (error) console.error("In Hand: mark all notifications failed", error);
    }
    setDb((d) => ({ ...d, notifications: d.notifications.map((n) => ({ ...n, read: true })) }));
  };
  const markRead = async (id) => {
    if (supabase) {
      const { error } = await markNotificationRead(id);
      if (error) console.error("In Hand: mark notification read failed", error);
    }
    setDb((d) => ({
      ...d,
      notifications: d.notifications.map((n) => (n.id === id ? { ...n, read: true } : n)),
    }));
  };

  // Wishlist match — persist for other collectors (Supabase); local row if recipient is you
  const checkWishlistMatch = async (newCard) => {
    if (!supabase) return;
    for (const u of db.users) {
      if (u.id === newCard.ownerId) continue;
      const hits = (u.wishlist || []).filter(
        (tag) => newCard.tags?.includes(tag) || newCard.line === tag
      );
      if (!hits.length) continue;
      const nid = `n${Date.now()}_${u.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12)}`;
      const ts = new Date().toISOString().slice(0, 16).replace("T", " ");
      const row = {
        id: nid,
        recipientId: u.id,
        type: "wishlist_match",
        read: false,
        title: "Wishlist match! 🔥",
        body: `${newCard.name} just listed — matches your wishlist`,
        cardId: newCard.id,
        link: "browse",
        relatedUserId: newCard.ownerId,
      };
      const { error } = await insertNotification(row);
      if (error) {
        console.error("In Hand: wishlist notification insert failed", error);
        continue;
      }
      if (u.id === activeUserId) {
        setDb((d) => ({
          ...d,
          notifications: [
            {
              id: nid,
              type: "wishlist_match",
              read: false,
              ts,
              title: row.title,
              body: row.body,
              cardId: newCard.id,
              link: "browse",
              userId: newCard.ownerId,
            },
            ...(d.notifications || []),
          ],
        }));
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rates = await fetchShippingRates();
        if (!cancelled) setUspsRates(rates);
      } catch (e) {
        console.warn("In Hand: shipping rates load failed, using defaults", e);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const saveUspsRates = async () => {
    setRatesSaving(true);
    try {
      const { error } = await saveShippingRates(uspsRates);
      if (error) throw error;
      notify("✅ Shipping rates saved");
    } catch (e) {
      console.error("In Hand: save shipping rates failed", e);
      notify("❌ Could not save rates (admin access required)");
    } finally {
      setRatesSaving(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (supabase) {
        try {
          const userId = authUser?.id || activeUserId;
          const fromCloud = await fetchAppDatabaseShape(supabase, userId);
          let users = fromCloud.users || [];
          if (authUser?.id && !users.some((u) => u.id === authUser.id)) {
            const { data: row } = await supabase
              .from("users")
              .select("*")
              .eq("id", authUser.id)
              .maybeSingle();
            if (row) users = [...users, userFromRow(row)];
          }
          if (!cancelled) setDb({
            users,
            cards: fromCloud.cards || [],
            transactions: fromCloud.transactions || [],
            shipments: fromCloud.shipments || [],
            disputes: fromCloud.disputes || [],
            ratings: fromCloud.ratings || [],
            messages: fromCloud.messages || [],
            notifications: fromCloud.notifications || [],
            tradeProposals: fromCloud.tradeProposals || [],
          });
        } catch (e) {
          console.error("In Hand: Supabase load failed (check RLS policies and seed).", e);
          if (!cancelled) {
            setDb(EMPTY_DB);
          }
        }
      } else {
        try {
          const r = await window.storage.get("inhand-db-v2");
          if (r) {
            const parsed = JSON.parse(r.value);
            setDb({ ...EMPTY_DB, ...parsed, tradeProposals: parsed.tradeProposals || [] });
          }
        } catch {}
      }
      if (!cancelled) setDbLoaded(true);
    }
    load();
    return () => { cancelled = true; };
  }, [authUser?.id]);

  // Backfill Ship cards for completed trades that never got shipment rows (older accepts).
  useEffect(() => {
    if (!dbLoaded || !activeUserId) return undefined;
    const completed = (db.tradeProposals || []).filter(
      (p) => p.status === "completed" && (p.proposerId === activeUserId || p.receiverId === activeUserId)
    );
    let cancelled = false;
    (async () => {
      for (const p of completed) {
        if (cancelled) return;
        if (tradeShipBackfillRef.current.has(p.id)) continue;
        const hasPair =
          (db.shipments || []).some((s) => s.id === `sh_trade_${p.id}_a`) &&
          (db.shipments || []).some((s) => s.id === `sh_trade_${p.id}_b`);
        if (hasPair) {
          tradeShipBackfillRef.current.add(p.id);
          continue;
        }
        tradeShipBackfillRef.current.add(p.id);
        await ensureTradeShipments(p, { silent: true });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run when proposals/shipments settle after load
  }, [dbLoaded, activeUserId, db.tradeProposals, db.shipments]);

  // After Stripe Checkout success redirect, resync DB from Supabase (webhook writes order).
  useEffect(() => {
    if (!supabase || !dbLoaded) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    let cancelled = false;
    (async () => {
      try {
        const userId = authUser?.id || activeUserId;
        const fromCloud = await fetchAppDatabaseShape(supabase, userId);
        if (cancelled) return;
        setDb({
          users: fromCloud.users || [],
          cards: fromCloud.cards || [],
          transactions: fromCloud.transactions || [],
          shipments: fromCloud.shipments || [],
          disputes: fromCloud.disputes || [],
          ratings: fromCloud.ratings || [],
          messages: fromCloud.messages || [],
          notifications: fromCloud.notifications || [],
          tradeProposals: fromCloud.tradeProposals || dbRef.current?.tradeProposals || [],
        });
        notify("✅ Payment complete — your order is synced.");
      } catch (e) {
        console.error("In Hand: post-checkout resync failed", e);
        notify("⚠️ Payment may have succeeded — refresh if you don’t see your order.");
      } finally {
        window.history.replaceState({}, "", window.location.pathname);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dbLoaded, authUser?.id]);

  useEffect(() => {
    if (!dbLoaded || supabase) return;
    async function save() { try { await window.storage.set("inhand-db-v2", JSON.stringify(db)); } catch {} }
    save();
  }, [db, dbLoaded]);

  const getUser = id => db.users.find(u=>u.id===id);
  const myUser = getUser(activeUserId);
  const myCards = db.cards.filter(c=>c.ownerId===activeUserId);
  const myTradeable = myCards.filter((c) => c.wantsTrade && !pendingTradeCardIds(db.tradeProposals).has(c.id));
  const lockedTradeIds = pendingTradeCardIds(db.tradeProposals);
  const otherCards = db.cards.filter(c=>c.ownerId!==activeUserId);
  const myTxns = db.transactions.filter(t=>t.buyerId===activeUserId||t.sellerId===activeUserId);
  const myTradeProposals = (db.tradeProposals || []).filter(
    (p) => p.proposerId === activeUserId || p.receiverId === activeUserId
  );
  const myPurchases = db.transactions.filter((t) => t.buyerId === activeUserId && t.type === "purchase");
  const vaultFiltered = myCards.filter((c) => {
    if (vaultFilter === "trade") return c.wantsTrade;
    if (vaultFilter === "sale") return c.wantsBuy;
    if (vaultFilter === "private") return !c.wantsTrade && !c.wantsBuy;
    return true;
  });

  useEffect(() => {
    if (!editingPhotos) {
      setVaultVideoDraft("");
      return;
    }
    const fig = db.cards.find((c) => c.id === editingPhotos && c.ownerId === activeUserId);
    setVaultVideoDraft(fig?.videoUrl || "");
  }, [editingPhotos, db.cards, activeUserId]);

  const notify = msg => { setToast(stripToastEmoji(msg)); setTimeout(()=>setToast(null),2500); };

  const openListingById = (listingId) => {
    const card = db.cards.find((c) => c.id === listingId);
    if (!card) {
      notify("Listing not found or no longer available.");
      return;
    }
    setTab("browse");
    const enrichedCard = { ...card, owner: getUser(card.ownerId), matchScore: computeMatch(myCards, card, myUser?.wishlist || []) };
    setDetailListing(enrichedCard);
  };

  useEffect(() => {
    const onOpenListing = (e) => {
      const id = e?.detail?.listingId;
      if (id) openListingById(id);
    };
    window.addEventListener("inhand:open-listing", onOpenListing);
    return () => window.removeEventListener("inhand:open-listing", onOpenListing);
  }, [db.cards]);

  useEffect(() => {
    if (!dbLoaded) return;
    let listingId =
      parseListingIdFromUrl(window.location.pathname) ||
      parseListingIdFromUrl(window.location.href);
    if (!listingId && typeof sessionStorage !== "undefined") {
      listingId = sessionStorage.getItem("inhand-pending-listing");
      if (listingId) sessionStorage.removeItem("inhand-pending-listing");
    }
    if (!listingId) return;
    openListingById(listingId);
    window.history.replaceState({}, document.title, "/");
  }, [dbLoaded, db.cards]);

  const openEditProfile = (tabId = "profile") => {
    setEditProfileTab(tabId);
    setShowEditProfile(true);
  };

  const handleExportMyData = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      user: myUser,
      listings: myCards,
      transactions: myTxns,
      shipments: (db.shipments || []).filter((s) => s.fromUser === activeUserId || s.toUser === activeUserId),
      ratings: (db.ratings || []).filter((r) => r.fromUserId === activeUserId || r.toUserId === activeUserId),
      disputes: (db.disputes || []).filter((d) => d.raisedBy === activeUserId || d.againstUserId === activeUserId),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `in-hand-export-${activeUserId}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify("📥 Data export downloaded");
  };

  const handleDeactivateAccount = async () => {
    for (const card of myCards) {
      if (supabase) await deleteListing(card.id);
    }
    setDb((d) => ({
      ...d,
      cards: d.cards.filter((c) => c.ownerId !== activeUserId),
    }));
    notify("Account deactivated — your listings are hidden");
  };

  const handleDeleteAccount = async () => {
    await handleDeactivateAccount();
    notify("Account deletion requested — signing out");
    onSignOut();
  };

  const handleAdminToggleVerified = async (userId, verified) => {
    if (supabase) {
      const { error } = await supabase.from("users").update({ verified }).eq("id", userId);
      if (error) {
        console.error("In Hand: verified toggle failed", error);
        notify("❌ Could not update verified badge");
        return;
      }
    }
    setDb((d) => ({
      ...d,
      users: d.users.map((u) => (u.id === userId ? { ...u, verified } : u)),
    }));
    notify(verified ? "✓ Seller verified" : "Verified badge removed");
  };

  const handleAdminResolveDispute = async (d, kind) => {
    const resolvedAt = new Date().toISOString().split("T")[0];
    const configs = {
      usps_claim: {
        resolution: "usps_claim",
        adminNote: "USPS insurance claim initiated. Buyer keeps item. Seller files claim at usps.com/help/claims.htm.",
        txnStatus: "completed",
        releaseFunds: true,
        disputeFrozen: false,
      },
      refund_full: {
        resolution: "refund_full",
        adminNote: "Full refund issued by admin.",
        txnStatus: "refunded",
        releaseFunds: false,
        disputeFrozen: false,
      },
      no_action: {
        resolution: "no_action",
        adminNote: "Dispute rejected — funds released to seller.",
        txnStatus: "completed",
        releaseFunds: true,
        disputeFrozen: false,
      },
    };
    const cfg = configs[kind];
    if (!cfg) return;

    if (supabase) {
      const { error: dErr } = await updateDisputeById(d.id, {
        status: "resolved",
        resolution: cfg.resolution,
        adminNote: cfg.adminNote,
        resolvedAt,
      });
      if (dErr) {
        console.error("In Hand: dispute resolve failed", dErr);
        notify("❌ Could not save dispute resolution");
        return;
      }
      const { error: tErr } = await updateTransaction(d.txnId, { status: cfg.txnStatus });
      if (tErr) console.error("In Hand: txn update on dispute resolve", tErr);
      if (d.shipmentId) {
        await updateShipmentById(d.shipmentId, {
          disputeFrozen: cfg.disputeFrozen,
          fundsReleased: cfg.releaseFunds,
        });
        if (cfg.releaseFunds && d.disputeType !== "trade") {
          await tryReleaseEscrow(d.shipmentId, false);
        }
      }
    }

    setDb((db) => ({
      ...db,
      disputes: db.disputes.map((x) =>
        x.id === d.id
          ? { ...x, status: "resolved", resolution: cfg.resolution, resolvedAt, adminNote: cfg.adminNote }
          : x
      ),
      transactions: db.transactions.map((t) =>
        t.id === d.txnId ? { ...t, status: cfg.txnStatus } : t
      ),
      shipments: d.shipmentId
        ? db.shipments.map((s) =>
            s.id === d.shipmentId
              ? { ...s, disputeFrozen: cfg.disputeFrozen, fundsReleased: cfg.releaseFunds || s.fundsReleased }
              : s
          )
        : db.shipments,
    }));

    const msgs = {
      usps_claim: "📮 USPS claim resolution applied",
      refund_full: "✅ Dispute resolved — full refund issued",
      no_action: "Dispute closed — funds released to seller",
    };
    notify(msgs[kind]);
  };

  const reloadFromSupabase = async () => {
    if (!supabase) return;
    try {
      const userId = authUser?.id || activeUserId;
      const fromCloud = await fetchAppDatabaseShape(supabase, userId);
      setDb({
        users: fromCloud.users || [],
        cards: fromCloud.cards || [],
        transactions: fromCloud.transactions || [],
        shipments: fromCloud.shipments || [],
        disputes: fromCloud.disputes || [],
        ratings: fromCloud.ratings || [],
        messages: fromCloud.messages || [],
        notifications: fromCloud.notifications || [],
        tradeProposals: fromCloud.tradeProposals || [],
      });
      notify("🔄 Reloaded from Supabase");
    } catch (e) {
      console.error("In Hand: Supabase reload failed", e);
      notify("❌ Could not reload from Supabase");
    }
  };

  const enriched = otherCards.map(c=>({ ...c, owner:getUser(c.ownerId), matchScore:computeMatch(myCards,c,myUser?.wishlist||[]) }));
  const filtered = enriched.filter(c=>{
    const q=search.toLowerCase();
    if (lockedTradeIds.has(c.id)) return false; // pending trade — hide from Browse
    return (!q||c.name.toLowerCase().includes(q)||c.line.toLowerCase().includes(q)||c.tags.some(t=>t.includes(q))||c.owner?.username.toLowerCase().includes(q))
      && (brandFilter==="All"||c.brand===brandFilter)
      && (lineFilter==="All"||c.line===lineFilter)
      && (typeFilter==="all"||(typeFilter==="trade"&&c.wantsTrade)||(typeFilter==="buy"&&c.wantsBuy));
  }).sort((a,b)=>sortBy==="match"?b.matchScore-a.matchScore:b.value-a.value);

  const handleSendTradeProposal = async ({ targetCard, offeredCardIds, topupSuggested }) => {
    if (!hasUsablePaymentMethod(myUser)) {
      setSetupPaymentModal({
        reason: "Add a payment method to continue",
        onReady: () => handleSendTradeProposal({ targetCard, offeredCardIds, topupSuggested }),
      });
      return;
    }
    const locked = pendingTradeCardIds(db.tradeProposals);
    if (locked.has(targetCard.id) || offeredCardIds.some((id) => locked.has(id))) {
      notify("❌ One of these figures is already in a pending trade");
      return;
    }
    const proposal = {
      id: "tp" + Date.now(),
      proposerId: activeUserId,
      receiverId: targetCard.ownerId,
      targetCardId: targetCard.id,
      offeredCardIds,
      topupSuggested: topupSuggested || 0,
      topupAgreed: 0,
      topupCounterRound: 0,
      topupStatus: topupSuggested > 0 ? "pending" : "none",
      lastTopupBy: topupSuggested > 0 ? activeUserId : null,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    if (supabase) {
      const { error } = await insertTradeProposal(proposal);
      if (error) {
        console.error("In Hand: trade proposal insert failed", error);
        notify("❌ Could not save trade proposal");
        return;
      }
      const nid = "n" + Date.now();
      await insertNotification({
        id: nid,
        recipientId: targetCard.ownerId,
        type: "trade_proposed",
        read: false,
        title: "New trade proposal",
        body: `${myUser?.username} wants to trade for ${targetCard.name}`,
        cardId: targetCard.id,
        link: "trades",
        relatedUserId: activeUserId,
      });
    }
    setDb((d) => ({
      ...d,
      tradeProposals: [proposal, ...(d.tradeProposals || [])],
    }));
    notify("🤝 Trade proposal sent — figures marked In Trade until it resolves");
    setTab("trades");
    setTradesView("proposals");
  };

  const pickShipAddr = (uid) => {
    const u = db.users.find((x) => x.id === uid);
    const a = u?.addresses?.find((x) => x.isDefault) || u?.addresses?.[0];
    if (!a?.street || !a?.city || !a?.state || !a?.zip) return null;
    return {
      name: a.name || u?.username || "",
      street: a.street,
      city: a.city,
      state: a.state,
      zip: a.zip,
      country: "US",
    };
  };

  /** Idempotent: create trade txn + dual Ship cards (stable ids). Backfills older completed trades. */
  const ensureTradeShipments = async (proposal, { silent = false } = {}) => {
    const targetCard = db.cards.find((c) => c.id === proposal.targetCardId);
    const offeredCards = (proposal.offeredCardIds || []).map((id) => db.cards.find((c) => c.id === id)).filter(Boolean);
    if (!targetCard || offeredCards.length === 0) {
      if (!silent) notify("❌ Trade figures no longer available for shipping");
      return { ok: false };
    }
    const tradeTxnId = `t_trade_${proposal.id}`;
    const shipIdA = `sh_trade_${proposal.id}_a`;
    const shipIdB = `sh_trade_${proposal.id}_b`;
    const offerNames = offeredCards.map((c) => c.name).join(" + ");
    const offerValue = offeredCards.reduce((s, c) => s + (c.value || 0), 0);
    const tradeTxn = {
      id: tradeTxnId,
      type: "trade",
      buyerId: proposal.proposerId,
      sellerId: proposal.receiverId,
      cardId: targetCard.id,
      amount: 0,
      fee: TRADE_FEE,
      net: 0,
      status: "completed",
      method: "trade",
      date: new Date().toISOString().split("T")[0],
      cardName: `Trade: ${offerNames} ⇄ ${targetCard.name}`,
      rated: false,
    };
    const shipA = {
      id: shipIdA,
      txnId: tradeTxnId,
      trackingNumber: "",
      carrier: "USPS Ground",
      status: "label_pending",
      estimatedDelivery: "",
      shippingCost: getShippingRate(offerValue)?.price || 0,
      shippingLabel: "",
      fromUser: proposal.proposerId,
      toUser: proposal.receiverId,
      figureName: offerNames,
      figureValue: offerValue,
      fundsReleased: false,
      autoReleased: false,
      deliveredAt: null,
      disputeFrozen: false,
      events: [],
      shipTo: pickShipAddr(proposal.receiverId),
      shipFrom: pickShipAddr(proposal.proposerId),
    };
    const shipB = {
      id: shipIdB,
      txnId: tradeTxnId,
      trackingNumber: "",
      carrier: "USPS Ground",
      status: "label_pending",
      estimatedDelivery: "",
      shippingCost: getShippingRate(targetCard.value)?.price || 0,
      shippingLabel: "",
      fromUser: proposal.receiverId,
      toUser: proposal.proposerId,
      figureName: targetCard.name,
      figureValue: targetCard.value,
      fundsReleased: false,
      autoReleased: false,
      deliveredAt: null,
      disputeFrozen: false,
      events: [],
      shipTo: pickShipAddr(proposal.proposerId),
      shipFrom: pickShipAddr(proposal.receiverId),
    };
    const tradeShips = [shipA, shipB];

    if (supabase) {
      const { error: txnErr } = await upsertTransaction(tradeTxn);
      if (txnErr) {
        console.error("In Hand: trade txn upsert failed", txnErr);
        if (!silent) notify(`❌ Could not save trade record: ${txnErr.message || "db error"}`);
        return { ok: false, error: txnErr };
      }
      for (const s of tradeShips) {
        const { error: shErr } = await upsertShipment(s);
        if (shErr) {
          console.error("In Hand: trade shipment upsert failed", shErr);
          if (!silent) notify(`❌ Could not create Ship cards: ${shErr.message || "db error"}`);
          return { ok: false, error: shErr };
        }
      }
    }

    setDb((d) => {
      const withoutTxn = (d.transactions || []).filter((t) => t.id !== tradeTxnId);
      const withoutShips = (d.shipments || []).filter((s) => s.id !== shipIdA && s.id !== shipIdB);
      return {
        ...d,
        transactions: [tradeTxn, ...withoutTxn],
        shipments: [...tradeShips, ...withoutShips],
      };
    });
    return { ok: true, ships: tradeShips, tradeTxn };
  };

  const openTradeShipping = async (proposal) => {
    const result = await ensureTradeShipments(proposal);
    setTab("shipping");
    if (result.ok) {
      notify("📦 Shipment card ready — tap Generate Shipping Label");
    }
  };

  const executeTradeSwap = async (proposal) => {
    const targetCard = db.cards.find((c) => c.id === proposal.targetCardId);
    const offeredCards = proposal.offeredCardIds.map((id) => db.cards.find((c) => c.id === id)).filter(Boolean);
    if (!targetCard || offeredCards.length === 0) {
      notify("❌ Trade figures no longer available");
      return false;
    }
    const topup = proposal.topupAgreed || proposal.topupSuggested || 0;
    const proposerTotal = offeredCards.reduce((s, c) => s + c.value, 0);
    const proposerPays = targetCard.value > proposerTotal;
    const topupFee = topup > 0 ? parseFloat((topup * PLATFORM_FEE).toFixed(2)) : 0;
    const txns = [];
    if (topup > 0) {
      const payerId = proposerPays ? proposal.proposerId : proposal.receiverId;
      const payeeId = proposerPays ? proposal.receiverId : proposal.proposerId;
      txns.push({
        id: proposal.topupPaymentIntentId ? `t_topup_${proposal.topupPaymentIntentId}` : `t_topup_${proposal.id}`,
        type: "topup",
        buyerId: payerId,
        sellerId: payeeId,
        cardId: targetCard.id,
        amount: topup,
        fee: topupFee,
        net: topup - topupFee,
        status: "in_escrow",
        method: "stripe_payment_sheet",
        date: new Date().toISOString().split("T")[0],
        cardName: `Top-up: ${offeredCards.map((c) => c.name).join(" + ")} ⇄ ${targetCard.name}`,
      });
    }

    if (supabase) {
      const { data: swapResult, error: swapErr } = await executeTradeProposal(proposal.id);
      if (swapErr) {
        console.error("In Hand: execute_trade_proposal failed", swapErr);
        notify("❌ Trade failed: could not swap figures in Supabase");
        return false;
      }
      if (swapResult && swapResult.ok === false) {
        console.error("In Hand: execute_trade_proposal rejected", swapResult);
        notify(`❌ Trade failed: ${swapResult.error || "swap rejected"}`);
        return false;
      }
      for (const t of txns) {
        const { error: txnErr } = await upsertTransaction(t);
        if (txnErr) {
          console.error("In Hand: trade transaction write failed", txnErr);
          notify("⚠️ Figures swapped; transaction log may be incomplete");
          break;
        }
      }
    }

    const shipResult = await ensureTradeShipments(proposal, { silent: false });
    if (!shipResult.ok) {
      notify("⚠️ Trade swapped, but Ship cards failed — tap Open Ship on the trade to retry");
    }

    if (supabase) {
      const nBase = Date.now();
      for (const uid of [proposal.proposerId, proposal.receiverId]) {
        await insertNotification({
          id: `n_trade_ship_${proposal.id}_${uid}_${nBase}`,
          recipientId: uid,
          type: "trade_accepted",
          read: false,
          title: "🤝 Trade accepted — next steps",
          body: `Pay your $${fmt(TRADE_FEE)} trade fee, then generate your USPS label in the Ship tab.`,
          link: "shipping",
          relatedUserId: uid === proposal.proposerId ? proposal.receiverId : proposal.proposerId,
        });
      }
    }

    setDb((d) => {
      const newCards = d.cards.map((c) => {
        if (c.id === targetCard.id) return { ...c, ownerId: proposal.proposerId, wantsTrade: false, wantsBuy: false };
        if (proposal.offeredCardIds.includes(c.id)) return { ...c, ownerId: proposal.receiverId, wantsTrade: false, wantsBuy: false };
        return c;
      });
      const ts = new Date().toISOString().slice(0, 16).replace("T", " ");
      const localNotifs = [proposal.proposerId, proposal.receiverId]
        .filter((uid) => uid === activeUserId)
        .map((uid) => ({
          id: `n_trade_ship_${proposal.id}_${uid}_local`,
          type: "trade_accepted",
          read: false,
          ts,
          title: "🤝 Trade accepted — next steps",
          body: `Pay your $${fmt(TRADE_FEE)} trade fee, then generate your USPS label in Ship.`,
          link: "shipping",
          userId: uid === proposal.proposerId ? proposal.receiverId : proposal.proposerId,
        }));
      const tradeTxn = shipResult.tradeTxn;
      const mergedTxns = tradeTxn
        ? [tradeTxn, ...txns.filter((t) => t.id !== tradeTxn.id), ...(d.transactions || []).filter((t) => t.id !== tradeTxn.id && !txns.some((x) => x.id === t.id))]
        : [...txns, ...(d.transactions || [])];
      const tradeShips = shipResult.ships || [];
      const shipIds = new Set(tradeShips.map((s) => s.id));
      return {
        ...d,
        cards: newCards,
        transactions: mergedTxns,
        shipments: [...tradeShips, ...(d.shipments || []).filter((s) => !shipIds.has(s.id))],
        notifications: [...localNotifs, ...(d.notifications || [])],
        tradeProposals: (d.tradeProposals || []).map((p) => (p.id === proposal.id ? { ...p, status: "completed", topupAgreed: topup, topupStatus: topup > 0 ? "accepted" : p.topupStatus } : p)),
      };
    });
    return true;
  };

  const refreshSavedCards = async () => {
    try {
      const { paymentMethods } = await syncPaymentMethods();
      const list = paymentMethods || [];
      setDb((d) => ({
        ...d,
        users: (d.users || []).map((u) =>
          u.id === activeUserId ? { ...u, paymentMethods: list } : u
        ),
      }));
      return list;
    } catch (e) {
      console.warn("In Hand: refreshSavedCards", e);
      return myUser?.paymentMethods || [];
    }
  };

  const requirePaymentMethod = (reason, onReady) => {
    if (hasUsablePaymentMethod(myUser)) {
      onReady?.();
      return true;
    }
    setSetupPaymentModal({ reason, onReady });
    return false;
  };

  const topupPayerIdForProposal = (proposal) => {
    const targetCard = db.cards.find((c) => c.id === proposal.targetCardId);
    const offeredCards = (proposal.offeredCardIds || []).map((id) => db.cards.find((c) => c.id === id)).filter(Boolean);
    if (!targetCard || !offeredCards.length) return null;
    const offerTotal = offeredCards.reduce((s, c) => s + (c.value || 0), 0);
    // Party receiving the higher-value side pays cash top-up when values differ
    return targetCard.value > offerTotal ? proposal.proposerId : proposal.receiverId;
  };

  const handleAcceptTradeProposal = async (proposal) => {
    const topup = Number(proposal.topupSuggested || proposal.topupAgreed || 0);
    const agreed = {
      ...proposal,
      topupAgreed: topup,
      topupStatus: topup > 0 ? "accepted" : proposal.topupStatus,
    };

    // No cash top-up — accept immediately (still require a card on file for marketplace trust)
    if (topup <= 0) {
      if (!hasUsablePaymentMethod(myUser)) {
        setSetupPaymentModal({
          reason: "Add a payment method to accept trades",
          onReady: () => handleAcceptTradeProposal(proposal),
        });
        return;
      }
      const ok = await executeTradeSwap(agreed);
      if (ok) {
        setTradeGuide({ proposal: agreed });
        notify("🤝 Trade accepted — pay fee & generate your label");
      }
      return;
    }

    const payerId = topupPayerIdForProposal(proposal);
    // Accepting party pays top-up when they owe; otherwise require payer to have a card, then charge acceptor UX per client: sheet on Accept
    // Client brief: Payment Sheet slides up when receiver taps Accept — charge the payer (active user if they owe, else they confirm while we charge their top-up if they are payer)
    const payerIsMe = payerId === activeUserId;

    if (!hasUsablePaymentMethod(myUser) && payerIsMe) {
      requirePaymentMethod("Add a payment method to pay the trade top-up", () => handleAcceptTradeProposal(proposal));
      return;
    }
    if (!payerIsMe) {
      const payer = getUser(payerId);
      if (!hasUsablePaymentMethod(payer)) {
        notify(`❌ ${payer?.username || "Your trade partner"} must add a payment method before you can accept (they owe the $${fmt(topup)} top-up)`);
        return;
      }
      // Partner owes — still open sheet for acceptor? Client said sheet on Accept.
      // Charge the acceptor only if they are payer; if partner pays, mark pending_topup and notify partner.
      if (supabase) {
        await updateTradeProposal(proposal.id, { status: "pending_topup", topupAgreed: topup, topupStatus: "pending_payment" });
      }
      setDb((d) => ({
        ...d,
        tradeProposals: (d.tradeProposals || []).map((p) =>
          p.id === proposal.id ? { ...p, status: "pending_topup", topupAgreed: topup, topupStatus: "pending_payment" } : p
        ),
      }));
      if (supabase) {
        await insertNotification({
          id: `n_topup_due_${proposal.id}_${Date.now()}`,
          recipientId: payerId,
          type: "trade_topup",
          read: false,
          title: "Pay trade top-up to complete accept",
          body: `Pay $${fmt(topup)} (held in escrow; In Hand keeps 5%). Then the trade completes.`,
          link: "trades",
          relatedUserId: activeUserId,
        });
      }
      notify(`⏳ Accepted pending $${fmt(topup)} top-up from ${payer?.username || "partner"}`);
      return;
    }

    // I owe the top-up — Stripe Payment Sheet on Accept (escrow)
    setPendingAcceptProposal(agreed);
    const fee = parseFloat((topup * PLATFORM_FEE).toFixed(2));
    const cardsOnFile = await refreshSavedCards();
    setPaymentSheet({
      mode: "topup",
      amountCents: Math.round(topup * 100),
      amountLabel: `$${fmt(topup)}`,
      breakdown: [
        { label: "Trade top-up (held in escrow)", amountCents: Math.round(topup * 100) },
      ],
      requireShipping: false,
      savedPaymentMethods: cardsOnFile,
      metadata: {
        purpose: "topup",
        proposal_id: proposal.id,
      },
      pendingAccept: agreed,
      subtitleNote: `In Hand keeps 5% ($${fmt(fee)}) from escrow; partner receives $${fmt(topup - fee)} after both figures deliver. Refunded if the trade is cancelled before shipping.`,
    });
  };

  const handlePayPendingTopup = async (proposal) => {
    const topup = Number(proposal.topupAgreed || proposal.topupSuggested || 0);
    if (topup <= 0) return;
    const cardsOnFile = await refreshSavedCards();
    if (!cardsOnFile.length && !hasUsablePaymentMethod(myUser)) {
      setSetupPaymentModal({
        reason: "Add a payment method to pay the trade top-up",
        onReady: () => handlePayPendingTopup(proposal),
      });
      return;
    }
    const fee = parseFloat((topup * PLATFORM_FEE).toFixed(2));
    const agreed = { ...proposal, topupAgreed: topup, topupStatus: "accepted" };
    setPendingAcceptProposal(agreed);
    setPaymentSheet({
      mode: "topup",
      amountCents: Math.round(topup * 100),
      amountLabel: `$${fmt(topup)}`,
      breakdown: [{ label: "Trade top-up (held in escrow)", amountCents: Math.round(topup * 100) }],
      requireShipping: false,
      savedPaymentMethods: cardsOnFile,
      metadata: { purpose: "topup", proposal_id: proposal.id },
      pendingAccept: agreed,
      subtitleNote: `In Hand keeps 5% ($${fmt(fee)}) from escrow. Refunded if cancelled before shipping.`,
    });
  };

  const refundTopupIfNeeded = async (proposal) => {
    if (!supabase || !proposal?.id || (!proposal.topupPaidAt && !proposal.topupPaymentIntentId)) return;
    try {
      const supabaseUrl = (process.env.REACT_APP_SUPABASE_URL || "").replace(/\/$/, "");
      const anon = process.env.REACT_APP_SUPABASE_ANON_KEY;
      const { data: sessWrap } = await supabase.auth.getSession();
      const token = sessWrap?.session?.access_token;
      if (!token) return;
      await fetch(`${supabaseUrl}/functions/v1/refund-trade-topup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          apikey: anon,
        },
        body: JSON.stringify({ proposalId: proposal.id }),
      });
    } catch (e) {
      console.error("In Hand: top-up refund failed", e);
    }
  };

  const handleDeclineTradeProposal = async (proposalId) => {
    const proposal = (db.tradeProposals || []).find((p) => p.id === proposalId);
    await refundTopupIfNeeded(proposal);
    if (supabase) {
      const { error } = await updateTradeProposal(proposalId, { status: "declined", topupStatus: "declined" });
      if (error) console.error("In Hand: decline trade proposal failed", error);
    }
    const ids = proposal ? proposalCardIds(proposal) : [];
    const names = cardNamesForIds(db.cards, ids);
    const nameStr = names.length ? names.join(", ") : "your figure";
    const body = `${nameStr} ${names.length > 1 ? "are" : "is"} available again (trade declined).`;
    const nBase = Date.now();
    const recipients = proposal ? [...new Set([proposal.proposerId, proposal.receiverId].filter(Boolean))] : [];
    if (supabase && proposal) {
      for (const uid of recipients) {
        await insertNotification({
          id: `n_trade_back_${proposal.id}_${uid}_${nBase}`,
          recipientId: uid,
          type: "trade_available",
          read: false,
          title: "Figure back available",
          body,
          link: "vault",
          relatedUserId: uid === proposal.proposerId ? proposal.receiverId : proposal.proposerId,
        });
      }
    }
    const ts = new Date().toISOString().slice(0, 16).replace("T", " ");
    setDb((d) => ({
      ...d,
      tradeProposals: (d.tradeProposals || []).map((p) => (p.id === proposalId ? { ...p, status: "declined", topupStatus: p.topupSuggested > 0 ? "declined" : p.topupStatus } : p)),
      notifications: proposal
        ? [
            ...recipients
              .filter((uid) => uid === activeUserId)
              .map((uid) => ({
                id: `n_trade_back_${proposal.id}_${uid}_local`,
                type: "trade_available",
                read: false,
                ts,
                title: "Figure back available",
                body,
                link: "vault",
                userId: uid === proposal.proposerId ? proposal.receiverId : proposal.proposerId,
              })),
            ...(d.notifications || []),
          ]
        : d.notifications,
    }));
    notify("Trade declined — figures are available again");
  };

  const handleWithdrawTradeProposal = async (proposalId) => {
    const proposal = (db.tradeProposals || []).find((p) => p.id === proposalId);
    await refundTopupIfNeeded(proposal);
    if (supabase) {
      const { error } = await updateTradeProposal(proposalId, { status: "withdrawn" });
      if (error) console.error("In Hand: withdraw trade proposal failed", error);
    }
    const ids = proposal ? proposalCardIds(proposal) : [];
    const names = cardNamesForIds(db.cards, ids);
    const nameStr = names.length ? names.join(", ") : "your figure";
    const body = `${nameStr} ${names.length > 1 ? "are" : "is"} available again (trade withdrawn).`;
    const nBase = Date.now();
    const recipients = proposal ? [...new Set([proposal.proposerId, proposal.receiverId].filter(Boolean))] : [];
    if (supabase && proposal) {
      for (const uid of recipients) {
        await insertNotification({
          id: `n_trade_back_${proposal.id}_${uid}_${nBase}`,
          recipientId: uid,
          type: "trade_available",
          read: false,
          title: "Figure back available",
          body,
          link: "vault",
          relatedUserId: uid === proposal.proposerId ? proposal.receiverId : proposal.proposerId,
        });
      }
    }
    const ts = new Date().toISOString().slice(0, 16).replace("T", " ");
    setDb((d) => ({
      ...d,
      tradeProposals: (d.tradeProposals || []).map((p) => (p.id === proposalId ? { ...p, status: "withdrawn" } : p)),
      notifications: proposal
        ? [
            ...recipients
              .filter((uid) => uid === activeUserId)
              .map((uid) => ({
                id: `n_trade_back_${proposal.id}_${uid}_local`,
                type: "trade_available",
                read: false,
                ts,
                title: "Figure back available",
                body,
                link: "vault",
                userId: uid === proposal.proposerId ? proposal.receiverId : proposal.proposerId,
              })),
            ...(d.notifications || []),
          ]
        : d.notifications,
    }));
    notify("Proposal withdrawn — figures are available again");
  };

  const handleCounterTopup = async (proposalId, amount) => {
    const existing = (db.tradeProposals || []).find((p) => p.id === proposalId);
    const nextRound = (existing?.topupCounterRound || 0) + 1;
    if (nextRound > 3) {
      notify("Maximum counter rounds reached");
      return;
    }
    if (supabase) {
      const { error } = await updateTradeProposal(proposalId, {
        topupSuggested: amount,
        topupStatus: "countered",
        topupCounterRound: nextRound,
        lastTopupBy: activeUserId,
      });
      if (error) {
        console.error("In Hand: counter top-up failed", error);
        notify("❌ Could not send counter offer");
        return;
      }
    }
    setDb((d) => ({
      ...d,
      tradeProposals: (d.tradeProposals || []).map((p) => {
        if (p.id !== proposalId) return p;
        return {
          ...p,
          topupSuggested: amount,
          topupStatus: "countered",
          topupCounterRound: nextRound,
          lastTopupBy: activeUserId,
        };
      }),
    }));
    setCounterTopupFor(null);
    notify("Counter offer sent");
  };

  const openListingDetail = (card) => setDetailListing(card);

  const handleAddUser = async (user) => {
    if (supabase) {
      const row = {
        id: user.id,
        username: user.username,
        avatar: user.avatar,
        rating: user.rating ?? 5,
        trades_completed: user.tradesCompleted ?? 0,
        joined: user.joined,
        location: user.location || "",
        wishlist: user.wishlist || [],
        wallet_balance: user.walletBalance ?? 0,
        payment_methods: user.paymentMethods || [],
        addresses: user.addresses || [],
        flag_count: 0,
        verified: !!user.verified,
      };
      const { error } = await supabase.from("users").insert(row);
      if (error) {
        console.error("In Hand: create user failed", error);
        notify("❌ Could not create user in Supabase");
        return;
      }
    }
    setDb((d) => ({ ...d, users: [...d.users, user] }));
    notify("✅ User created");
  };

  const handleAdminDeleteUser = async (userId) => {
    if (userId === activeUserId) {
      notify("Cannot delete your own account here — use Account → Privacy");
      return;
    }
    if (!window.confirm("Delete this user and their listings from the app database?")) return;
    if (supabase) {
      await supabase.from("users").delete().eq("id", userId);
    }
    setDb((d) => ({
      ...d,
      users: d.users.filter((u) => u.id !== userId),
      cards: d.cards.filter((c) => c.ownerId !== userId),
      transactions: d.transactions.filter((t) => t.buyerId !== userId && t.sellerId !== userId),
    }));
    notify("User removed");
  };

  const handleAddCard = async (card) => {
    if (supabase) {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) {
          notify("❌ Sign in again to save to your vault.");
          return;
        }
        await ensureUserProfile(user);

        const photos = await resolveListingPhotosForSave(
          card.photos,
          user.id,
          card.id
        );
        const toSave = {
          ...card,
          ownerId: user.id,
          photos,
          image: photos[0] || card.image,
        };

        const { error } = await createListing(toSave);
        if (error) throw error;
        card = toSave;
      } catch (e) {
        console.error("In Hand: create listing failed", e);
        notify(`❌ ${formatListingSaveError(e)}`);
        return;
      }
    }
    setDb(d=>({...d,cards:[...d.cards,card]}));
    checkWishlistMatch(card);
    notify("✅ Figure added!");
  };

  const handleUpdateCard = async (card) => {
    if (supabase) {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) {
          notify("❌ Sign in again to update your listing.");
          return;
        }
        const photos = await resolveListingPhotosForSave(
          card.photos,
          user.id,
          card.id
        );
        const patch = {
          name: card.name,
          brand: card.brand,
          line: card.line,
          isNew: card.isNew,
          value: card.value,
          image: photos[0] || card.image,
          photos,
          tags: card.tags,
          description: card.description || null,
          wantsTrade: card.wantsTrade,
          wantsBuy: card.wantsBuy,
          videoUrl: card.videoUrl || null,
        };
        const { error } = await updateListing(card.id, patch);
        if (error) throw error;
        card = { ...card, ...patch };
      } catch (e) {
        console.error("In Hand: update listing failed", e);
        notify(`❌ ${formatListingSaveError(e)}`);
        return;
      }
    }
    setDb((d) => ({
      ...d,
      cards: d.cards.map((c) => (c.id === card.id ? { ...c, ...card } : c)),
    }));
    notify("✅ Listing updated");
  };

  const handleSaveVaultCard = async (card, opts = {}) => {
    if (card.wantsBuy && !hasStripeConnect(myUser)) {
      notify("Set up payouts to receive money from sales");
      try {
        await handleConnectPayouts();
      } catch {
        /* notified inside */
      }
      return;
    }
    if (opts.isDelete || card?._delete) {
      await handleDeleteCard(card.id);
      setEditingCard(null);
      return;
    }
    if (opts.isEdit) {
      await handleUpdateCard(card);
      setEditingCard(null);
      return;
    }
    await handleAddCard(card);
  };

  const handleDeleteCard = async (cardId) => {
    if (supabase) {
      const { error } = await deleteListing(cardId);
      if (error) {
        console.error("In Hand: delete listing failed", error);
        notify("❌ Could not delete figure in Supabase");
        return;
      }
    }
    setDb(d=>({...d,cards:d.cards.filter(c=>c.id!==cardId)}));
    notify("🗑️ Figure removed");
  };

  const handleSaveCardPhotos = async (cardId, photos) => {
    if (supabase) {
      const { error } = await updateListing(cardId, { photos });
      if (error) {
        console.error("In Hand: update listing photos failed", error);
        notify("❌ Could not save photos to Supabase");
        return;
      }
    }
    setDb((d) => ({
      ...d,
      cards: d.cards.map((c) => (c.id === cardId ? { ...c, photos } : c)),
    }));
    notify("📷 Photos saved!");
    setEditingPhotos(null);
  };

  const handleSaveListingVideo = async (cardId) => {
    const trimmed = (vaultVideoDraft || "").trim();
    if (supabase) {
      const { error } = await updateListing(cardId, { videoUrl: trimmed || null });
      if (error) {
        console.error("In Hand: listing video URL save failed", error);
        notify("❌ Could not save video link to Supabase");
        return;
      }
    }
    setDb((d) => ({
      ...d,
      cards: d.cards.map((c) => (c.id === cardId ? { ...c, videoUrl: trimmed } : c)),
    }));
    notify(trimmed ? "🎬 Video link saved" : "Video link cleared");
  };

  const handleToggleListing = async (cardId, field) => {
    const card = db.cards.find((c) => c.id === cardId);
    if (!card) return;
    if (lockedTradeIds.has(cardId)) {
      notify("This figure is In Trade — finish, decline, or withdraw the proposal first");
      return;
    }
    const nextVal = !card[field];
    if (field === "wantsBuy" && nextVal && !hasStripeConnect(myUser)) {
      notify("Set up payouts to receive money from sales");
      try {
        await handleConnectPayouts();
      } catch (e) {
        /* handleConnectPayouts notifies */
      }
      return;
    }
    if (supabase) {
      const { error } = await updateListing(cardId, { [field]: nextVal });
      if (error) {
        console.error("In Hand: listing toggle failed", error);
        notify("❌ Could not update listing");
        return;
      }
    }
    setDb((d) => ({
      ...d,
      cards: d.cards.map((c) => (c.id === cardId ? { ...c, [field]: nextVal } : c)),
    }));
    notify(nextVal ? (field === "wantsTrade" ? "Listed for trade" : "Listed for sale") : (field === "wantsTrade" ? "Removed from trade listings" : "Removed from sale listings"));
  };

  const handlePurchaseWithCard = async (card) => {
    const cardsOnFile = await refreshSavedCards();
    if (!cardsOnFile.length && !hasUsablePaymentMethod(myUser)) {
      setCheckoutCard(null);
      setSetupPaymentModal({
        reason: "Add a payment method to continue",
        onReady: () => {
          setCheckoutCard(card);
          handlePurchaseWithCard(card);
        },
      });
      return;
    }
    const shippingRate = getShippingRate(card.value) || { price: 0 };
    const fee = parseFloat((card.value * PLATFORM_FEE).toFixed(2));
    const shipping = Number(shippingRate.price) || 0;
    const insurance = getInsuranceCost(card.value);
    const grandTotal = parseFloat((card.value + fee + shipping + insurance).toFixed(2));
    const defaultAddr = myUser?.addresses?.find((a) => a.isDefault) || myUser?.addresses?.[0];
    setCheckoutCard(null);
    setPaymentSheet({
      mode: "purchase",
      listingId: card.id,
      card,
      amountCents: Math.round(grandTotal * 100),
      amountLabel: `$${fmt(grandTotal)}`,
      requireShipping: true,
      savedPaymentMethods: cardsOnFile.length ? cardsOnFile : myUser?.paymentMethods || [],
      defaultShipping: defaultAddr
        ? { name: defaultAddr.name, street: defaultAddr.street, city: defaultAddr.city, state: defaultAddr.state, zip: defaultAddr.zip }
        : { name: myUser?.username || "", street: "", city: "", state: "", zip: "" },
    });
  };

  const handleConnectPayouts = async () => {
    try {
      notify("Opening bank setup in the app…");
      const result = await startStripeConnectOnboarding();
      if (result.accountId) {
        setDb((d) => ({
          ...d,
          users: d.users.map((u) =>
            u.id === activeUserId ? { ...u, stripeAccountId: result.accountId } : u
          ),
        }));
      }
      if (result.url) {
        await openConnectOnboardingInApp(result.url);
        notify(
          result.ready
            ? "Payout dashboard opened in-app — close the sheet to return"
            : "Finish bank details in the sheet, then close it to return to In Hand",
        );
      }
    } catch (err) {
      console.error("In Hand: Connect onboarding failed", err);
      notify(`❌ ${err?.message || "Could not start Stripe Connect"}`);
    }
  };

  const handleReleaseFunds = async (shipment) => {
    const txn = db.transactions.find(t=>t.id===shipment.txnId);
    if(!txn) return;
    if (supabase) {
      const { data, error } = await tryReleaseEscrow(shipment.id, false);
      if (error || !data?.ok) {
        console.error("In Hand: escrow release RPC failed", error || data);
        notify(data?.error ? `❌ ${data.error}` : "❌ Could not release funds in Supabase");
        return;
      }
      try {
        await transferSellerPayout(shipment.id);
      } catch (payoutErr) {
        console.warn("In Hand: Connect transfer after escrow", payoutErr);
      }
    }
    setDb(d=>({
      ...d,
      users: d.users.map(u => {
        if(u.id===shipment.fromUser) return {...u, walletBalance:parseFloat((u.walletBalance+txn.net).toFixed(2))};
        return u;
      }),
      transactions: d.transactions.map(t=>t.id===txn.id?{...t,status:"completed"}:t),
      shipments: d.shipments.map(s=>s.id===shipment.id?{...s,fundsReleased:true}:s),
    }));
    notify("✅ Funds released — bank payout ~2 business days after Connect transfer");
  };

  const handleLabelCreated = async (shipment, trackingNumber, extra = {}) => {
    const simEvents = [
      ...(shipment.events || []),
      { date: new Date().toISOString().slice(0, 16).replace("T", " "), location: "Origin", description: "Shipping label created — ready to drop off" },
    ];
    const patch = {
      trackingNumber,
      status: "accepted",
      events: simEvents,
      shippingLabel: extra.labelUrl || shipment.shippingLabel || "",
      carrier: extra.carrier || shipment.carrier || "USPS",
    };
    if (supabase) {
      const { error } = await updateShipmentById(shipment.id, patch);
      if (error) {
        console.error("In Hand: label save failed", error);
        notify("❌ Could not save label in Supabase");
        return;
      }
      await insertNotification({
        id: `n_label_partner_${shipment.id}_${Date.now()}`,
        recipientId: shipment.toUser,
        type: "shipping",
        read: false,
        title: "Your trade partner has generated their label",
        body: `${shipment.figureName}: label created. Tracking ${trackingNumber}.`,
        link: "shipping",
        relatedUserId: shipment.fromUser,
      });
    }
    setDb((d) => ({
      ...d,
      shipments: d.shipments.map((s) => (s.id === shipment.id ? { ...s, ...patch, tradeFeePaid: !!s.tradeFeePaid } : s)),
    }));
    setAddTrackingFor(null);
    notify("🏷️ Label created — ready to drop off");
  };

  const markShipmentTradeFeePaid = async (shipment, paymentIntentId) => {
    const feeEvent = {
      date: new Date().toISOString().slice(0, 16).replace("T", " "),
      location: "Billing",
      description: "Trade fee paid",
      paymentIntentId: paymentIntentId || "",
    };
    const events = [...(shipment.events || []).filter((e) => !/trade fee paid/i.test(e?.description || "")), feeEvent];
    if (supabase) {
      const { error } = await updateShipmentById(shipment.id, { events });
      if (error) console.error("In Hand: trade fee mark failed", error);
    }
    const next = { ...shipment, events, tradeFeePaid: true };
    setDb((d) => ({
      ...d,
      shipments: (d.shipments || []).map((s) => (s.id === shipment.id ? next : s)),
    }));
    return next;
  };

  const generateLabelAfterFee = async (shipment, { shipFrom, shipTo, buyer } = {}) => {
    if (!supabase) throw new Error("Supabase required");
    const phoneDigits = String(shipFrom?.phone || "").replace(/\D/g, "");
    const sellerPhone =
      phoneDigits.length === 11 && phoneDigits.startsWith("1")
        ? phoneDigits.slice(1)
        : phoneDigits.length >= 10
          ? phoneDigits.slice(-10)
          : "";
    if (!sellerPhone) {
      throw new Error("Add a phone number to your shipping address (Account → Shipping Addresses), then tap Generate Label.");
    }
    let sellerEmail = "";
    try {
      const { data: sess } = await supabase.auth.getSession();
      sellerEmail = sess?.session?.user?.email || "";
    } catch {
      /* ignore */
    }
    const result = await createShippingLabel({
      shipmentId: shipment.id,
      fromAddress: {
        ...shipFrom,
        email: shipFrom?.email || sellerEmail || undefined,
        phone: sellerPhone,
      },
      toAddress: {
        ...shipTo,
        email: shipTo?.email || buyer?.email || undefined,
        phone: shipTo?.phone || undefined,
      },
    });
    await handleLabelCreated(shipment, result.trackingNumber, {
      labelUrl: result.labelUrl,
      carrier: result.carrier || "USPS",
    });
  };

  const handleMarkShipped = async (shipment) => {
    if (!shipment?.trackingNumber) {
      notify("Generate a label first");
      return;
    }
    const events = [
      ...(shipment.events || []),
      { date: new Date().toISOString().slice(0, 16).replace("T", " "), location: "Origin", description: "Marked as shipped / dropped off" },
    ];
    if (supabase) {
      const { error } = await updateShipmentById(shipment.id, { status: "in_transit", events });
      if (error) {
        console.error("In Hand: mark shipped failed", error);
        notify("❌ Could not update shipment");
        return;
      }
      await insertNotification({
        id: `n_shipped_${shipment.id}_${Date.now()}`,
        recipientId: shipment.toUser,
        type: "shipping",
        read: false,
        title: "📦 Your figure is on the way",
        body: `Tracking number: ${shipment.trackingNumber}`,
        link: "shipping",
        relatedUserId: shipment.fromUser,
      });
    }
    setDb((d) => ({
      ...d,
      shipments: d.shipments.map((s) => (s.id === shipment.id ? { ...s, status: "in_transit", events } : s)),
    }));
    notify("📦 Marked as shipped — partner notified");
  };

  const handleAddTracking = async (txnId, trackingNumber) => {
    const target = (db.shipments || []).find((s) => s.txnId === txnId || s.id === txnId);
    if (target) {
      await handleLabelCreated(target, trackingNumber);
      return;
    }
    const simEvents = [
      { date: new Date().toISOString().slice(0,16).replace("T"," "), location:"Origin", description:"Shipping label created" },
    ];
    if (supabase) {
      const { error } = await updateShipmentByTxnId(txnId, {
        trackingNumber,
        status: "accepted",
        events: simEvents,
      });
      if (error) {
        console.error("In Hand: add tracking failed", error);
        notify("❌ Could not save tracking in Supabase");
        return;
      }
    }
    setDb(d=>({...d, shipments:d.shipments.map(s=>s.txnId===txnId?{...s, trackingNumber, status:"accepted", events:simEvents}:s)}));
    setAddTrackingFor(null);
    notify("📦 Tracking number added!");
  };

  const simulateDelivery = async (shipmentId) => {
    const deliveredAt = new Date().toISOString();
    const target = db.shipments.find(s => s.id === shipmentId);
    if (supabase && target) {
      const nextEvents = [...(target.events||[]), { date:deliveredAt.slice(0,16).replace("T"," "), location:"Destination", description:"Delivered — Front Door" }];
      const { error } = await updateShipmentById(shipmentId, {
        status: "delivered",
        deliveredAt,
        events: nextEvents,
      });
      if (error) {
        console.error("In Hand: delivery simulation update failed", error);
        notify("❌ Could not mark delivered in Supabase");
        return;
      }
    }
    setDb(d=>({...d, shipments:d.shipments.map(s=>{
      if(s.id!==shipmentId) return s;
      const events=[...s.events,{ date:deliveredAt.slice(0,16).replace("T"," "), location:"Destination", description:"Delivered — Front Door" }];
      return {...s, status:"delivered", deliveredAt, events};
    })}));
    notify("📬 Package delivered! Funds auto-release in 7 days.");
  };

  // ── AUTO-RELEASE: 7d after delivery, credit seller in UI + persist txn/shipment to Supabase ──
  useEffect(() => {
    if (!dbLoaded) return;

    const runAutoRelease = async () => {
      const d = dbRef.current;
      const now = Date.now();
      const toRelease = (d.shipments || []).filter((s) => {
        if (s.status !== "delivered" || s.fundsReleased || !s.deliveredAt || s.disputeFrozen) return false;
        const hoursElapsed = (now - new Date(s.deliveredAt).getTime()) / (1000 * 60 * 60);
        return hoursElapsed >= 168;
      });
      if (toRelease.length === 0) return;

      if (supabase) {
        for (const s of toRelease) {
          const { data, error } = await tryReleaseEscrow(s.id, true);
          if (error || !data?.ok) {
            console.error("In Hand: auto-release RPC failed", s.id, error || data);
            continue;
          }
          try {
            await transferSellerPayout(s.id);
          } catch (payoutErr) {
            console.warn("In Hand: Connect transfer after auto-release", s.id, payoutErr);
          }
        }
      }

      setDb((prev) => {
        const now2 = Date.now();
        let changed = false;
        const newShipments = (prev.shipments || []).map((s) => {
          if (s.status === "delivered" && !s.fundsReleased && s.deliveredAt) {
            const deliveredMs = new Date(s.deliveredAt).getTime();
            const hoursElapsed = (now2 - deliveredMs) / (1000 * 60 * 60);
            if (hoursElapsed >= 168) {
              changed = true;
              return { ...s, fundsReleased: true, autoReleased: true };
            }
          }
          return s;
        });
        if (!changed) return prev;
        const releasedShipments = newShipments.filter(
          (s) => s.autoReleased && !prev.shipments.find((os) => os.id === s.id)?.autoReleased
        );
        const newUsers = prev.users.map((u) => {
          const earned = releasedShipments
            .filter((s) => s.fromUser === u.id)
            .reduce((sum, s) => {
              const txn = prev.transactions.find((t) => t.id === s.txnId);
              return sum + (txn ? txn.net : 0);
            }, 0);
          if (earned > 0) return { ...u, walletBalance: parseFloat((u.walletBalance + earned).toFixed(2)) };
          return u;
        });
        const newTxns = prev.transactions.map((t) => {
          const released = releasedShipments.find((s) => s.txnId === t.id);
          return released ? { ...t, status: "completed" } : t;
        });
        return { ...prev, shipments: newShipments, users: newUsers, transactions: newTxns };
      });
    };

    runAutoRelease();
    const interval = setInterval(runAutoRelease, 60000);
    return () => clearInterval(interval);
  }, [dbLoaded]);

  // After delivery + 7 days, prompt rating if not yet rated
  useEffect(() => {
    if (!dbLoaded || !activeUserId) return;
    const due = (db.shipments || []).filter((s) => {
      if (s.status !== "delivered" || !s.deliveredAt) return false;
      const days = (Date.now() - new Date(s.deliveredAt).getTime()) / 86400000;
      if (days < 7) return false;
      const txn = (db.transactions || []).find((t) => t.id === s.txnId);
      if (!txn || txn.rated) return false;
      const iAmParty = s.fromUser === activeUserId || s.toUser === activeUserId;
      if (!iAmParty) return false;
      const already = (db.ratings || []).some((r) => r.txnId === txn.id && r.fromUserId === activeUserId);
      return !already;
    });
    if (!due.length || ratingModal) return;
    const s = due[0];
    const txn = db.transactions.find((t) => t.id === s.txnId);
    const otherId = s.fromUser === activeUserId ? s.toUser : s.fromUser;
    const otherUser = getUser(otherId);
    if (txn && otherUser) {
      setRatingModal({ txn, otherUser, isBuyer: s.toUser === activeUserId });
      notify("⭐ Rate your trade partner to finish this order");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prompt once when delivered+7d; avoid reopening on every db tick
  }, [dbLoaded, db.shipments, db.ratings, activeUserId]);


  // ── MESSAGING ──
  const myThreads = (db.messages||[]).filter(th => th.participants.includes(activeUserId));
  const unreadCount = myThreads.reduce((n, th) => {
    const last = th.messages[th.messages.length - 1];
    return last && last.from !== activeUserId ? n + 1 : n;
  }, 0);

  const openThread = async (otherUserId, card, initialText) => {
    const text = initialText?.trim();
    const existing = (db.messages||[]).find(th =>
      th.participants.includes(activeUserId) &&
      th.participants.includes(otherUserId) &&
      th.cardId === card?.id
    );
    if (existing) {
      setActiveThread(existing.id);
      setTab("messages");
      if (text) await sendMessage(existing.id, text);
      return;
    }
    const newThread = {
      id: "th" + Date.now(),
      participants: [activeUserId, otherUserId],
      cardId: card?.id || null,
      cardName: card?.name || null,
      cardImage: card?.photos?.[0] || card?.image || null,
      messages: [],
    };
    if (supabase) {
      const { error } = await insertConversation(newThread);
      if (error) {
        console.error("In Hand: conversation creation failed", error);
        notify("❌ Could not start conversation");
        return;
      }
    }
    setDb(d => ({ ...d, messages: [...(d.messages||[]), newThread] }));
    setActiveThread(newThread.id);
    setTab("messages");
    if (text) await sendMessage(newThread.id, text);
  };

  const sendMessage = async (threadId, text) => {
    if (!text.trim()) return;
    const msg = { id:"m"+Date.now(), from:activeUserId, text:text.trim(), ts:new Date().toISOString().slice(0,16).replace("T"," ") };
    if (supabase) {
      const { error } = await insertChatMessage(threadId, msg);
      if (error) {
        console.error("In Hand: chat message insert failed", error);
        notify("❌ Message failed to send");
        return;
      }
    }
    setDb(d => ({ ...d, messages:(d.messages||[]).map(th => th.id===threadId ? {...th, messages:[...th.messages, msg]} : th) }));
  };

  const flagMessage = async (threadId, text, label) => {
    const thread = (db.messages||[]).find(th => th.id === threadId);
    const nextFlags = [...(thread?.flags||[]), { text, label, by:activeUserId, ts:new Date().toISOString() }];
    const nextFlagCount = (thread?.flagCount||0) + 1;
    if (supabase) {
      const { error } = await updateConversationFlags(threadId, nextFlags, nextFlagCount);
      if (error) {
        console.error("In Hand: message flag update failed", error);
        notify("❌ Could not flag message in Supabase");
        return;
      }
      const { error: uErr } = await updateOwnUser(activeUserId, { flagCount: (myUser?.flagCount || 0) + 1 });
      if (uErr) {
        console.error("In Hand: user flag count update failed", uErr);
        notify("⚠️ Thread flagged; profile flag count may be out of sync");
      }
    }
    setDb(d => ({
      ...d,
      messages: (d.messages||[]).map(th => th.id===threadId ? {...th, flagCount:(th.flagCount||0)+1, flags:[...(th.flags||[]),{ text, label, by:activeUserId, ts:new Date().toISOString() }]} : th),
      users: d.users.map(u => u.id===activeUserId ? {...u, flagCount:(u.flagCount||0)+1} : u),
    }));
    notify(`🚫 Message blocked — ${label} not allowed`);
  };

  const handleSaveAddresses = async (newAddresses) => {
    if (supabase) {
      const { error } = await updateOwnUser(activeUserId, { addresses: newAddresses });
      if (error) {
        console.error("In Hand: addresses save failed", error);
        notify("❌ Could not save addresses to Supabase");
        return;
      }
    }
    setDb(d => ({ ...d, users: d.users.map(u => u.id === activeUserId ? {...u, addresses: newAddresses} : u) }));
    notify("📍 Addresses saved!");
  };

  const handleSaveProfile = async ({ username, avatar, location, wishlist }) => {
    if (supabase) {
      const { error } = await updateOwnUser(activeUserId, { username, avatar, location, wishlist });
      if (error) {
        console.error("In Hand: profile save failed", error);
        notify("❌ Could not save profile to Supabase");
        return;
      }
    }
    setDb(d => ({ ...d, users: d.users.map(u => u.id === activeUserId ? {...u, username, avatar, location, wishlist} : u) }));
    notify("✅ Profile updated!");
  };

  const handleSubmitDispute = async ({ txn, shipment, reason, detail, disputeKind }) => {
    const isTrade = disputeKind === "trade";
    const counterpartyId = txn.buyerId === activeUserId ? txn.sellerId : txn.buyerId;
    const counterparty = getUser(counterpartyId);
    const dispute = {
      id: "d" + Date.now(),
      txnId: txn.id,
      raisedBy: activeUserId,
      againstUserId: counterpartyId,
      shipmentId: shipment?.id || null,
      reason,
      detail,
      status: "open",
      resolution: null,
      adminNote: null,
      raisedAt: new Date().toISOString().split("T")[0],
      resolvedAt: null,
      figureValue: txn.amount ?? 0,
      figureName: txn.cardName,
      disputeType: isTrade ? "trade" : "purchase",
      againstUsername: counterparty?.username || "",
    };
    if (supabase) {
      const { error: dErr } = await insertDispute(dispute);
      if (dErr) {
        console.error("In Hand: dispute insert failed", dErr);
        notify("❌ Could not file dispute in Supabase");
        return;
      }
      if (!isTrade && shipment?.id) {
        const { error: sErr } = await updateShipmentById(shipment.id, { disputeFrozen: true });
        if (sErr) {
          console.error("In Hand: dispute shipment freeze update failed", sErr);
          notify("❌ Could not file dispute in Supabase");
          return;
        }
      }
      if (!isTrade) {
        const { error: tErr } = await updateTransaction(txn.id, { status: "disputed" });
        if (tErr) {
          console.error("In Hand: dispute transaction status update failed", tErr);
          notify("❌ Could not file dispute in Supabase");
          return;
        }
      }
    }
    setDb((d) => ({
      ...d,
      disputes: [...(d.disputes || []), dispute],
      shipments:
        !isTrade && shipment?.id
          ? d.shipments.map((s) => (s.id === shipment.id ? { ...s, disputeFrozen: true } : s))
          : d.shipments,
      transactions: !isTrade
        ? d.transactions.map((t) => (t.id === txn.id ? { ...t, status: "disputed" } : t))
        : d.transactions,
    }));
    setDisputeModal(null);
    notify(
      isTrade
        ? "🤝 Trade dispute filed — support will review."
        : "🚨 Dispute filed — escrow frozen. Admin will review within 24h."
    );
  };

  const handleSubmitRating = async ({ txn, toUserId, score, comment, type }) => {
    const rating = { id:"r"+Date.now(), txnId:txn.id, fromUserId:activeUserId, toUserId, score, comment, type, date:new Date().toISOString().split("T")[0] };
    if (supabase) {
      const { error: rErr } = await insertRating(rating);
      if (rErr) {
        console.error("In Hand: rating insert failed", rErr);
        notify("❌ Could not submit rating in Supabase");
        return;
      }
      const { error: tErr } = await updateTransaction(txn.id, { rated: true });
      if (tErr) {
        console.error("In Hand: rating transaction update failed", tErr);
        notify("❌ Could not submit rating in Supabase");
        return;
      }
    }
    // Recalculate user rating average
    setDb(d => {
      const allRatings = [...(d.ratings||[]), rating].filter(r=>r.toUserId===toUserId);
      const newAvg = parseFloat((allRatings.reduce((s,r)=>s+r.score,0)/allRatings.length).toFixed(1));
      return {
        ...d,
        ratings: [...(d.ratings||[]), rating],
        users: d.users.map(u => u.id===toUserId ? {...u, rating:newAvg, tradesCompleted:u.tradesCompleted+1} : u),
        transactions: d.transactions.map(t => t.id===txn.id ? {...t, rated:true} : t),
      };
    });
    setRatingModal(null);
    notify("⭐ Rating submitted — thanks!");
  };

  const goToTab = (id) => {
    setTab(id);
    setDetailListing(null);
    if (id !== "messages") setActiveThread(null);
  };

  const pendingIncoming = myTradeProposals.filter((p) => p.status === "pending" && p.receiverId === activeUserId).length;
  const pendingSent = myTradeProposals.filter((p) => p.status === "pending" && p.proposerId === activeUserId).length;
  const completedTrades = myTradeProposals.filter((p) => p.status === "completed").length;
  const shipActionCount = (db.shipments || []).filter(
    (s) => s.fromUser === activeUserId && (!s.trackingNumber || s.status === "accepted" || s.status === "label_created")
  ).length;

  const txnColor = t => t.type==="purchase"?"#ff6b6b":(t.type==="sale"||t.type==="topup")?"#00b894":"#3A7BD5";
  const txnSign  = t => t.buyerId===activeUserId?"-":"+";
  const txnAmt   = t => t.buyerId===activeUserId?t.amount:t.net;

  return (
    <div className="inhand-shell">
      {toast && <div className="inhand-toast">{toast}</div>}
      {(showAddCard || editingCard) && (
        <AddCardModal
          ownerId={activeUserId}
          initialCard={editingCard}
          onSave={handleSaveVaultCard}
          onClose={() => { setShowAddCard(false); setEditingCard(null); }}
        />
      )}
      {showAddUser && <AddUserModal onSave={handleAddUser} onClose={()=>setShowAddUser(false)} />}
      {checkoutCard && <CheckoutModal card={checkoutCard} seller={getUser(checkoutCard.ownerId)} onPayWithCard={()=>handlePurchaseWithCard(checkoutCard)} onClose={()=>setCheckoutCard(null)} />}
      {setupPaymentModal && (
        <SetupPaymentModal
          title="Add a payment method"
          subtitle={setupPaymentModal.reason || "Add a payment method to continue"}
          onSuccess={(methods) => {
            const list = Array.isArray(methods) ? methods : [];
            if (!list.length) {
              notify("❌ Card confirmed but not listed — tap Refresh from Stripe");
              return;
            }
            setDb((d) => ({
              ...d,
              users: (d.users || []).map((u) =>
                u.id === activeUserId ? { ...u, paymentMethods: list } : u
              ),
            }));
            const ready = setupPaymentModal.onReady;
            setSetupPaymentModal(null);
            notify(`✅ Card saved ···· ${list[0]?.last4 || ""}`);
            ready?.();
          }}
          onClose={() => setSetupPaymentModal(null)}
        />
      )}
      {showInstantPayoutCard && (
        <InstantPayoutCardModal
          onSuccess={(result) => {
            setDb((d) => ({
              ...d,
              users: (d.users || []).map((u) =>
                u.id === activeUserId
                  ? {
                      ...u,
                      stripeAccountId: result.accountId || u.stripeAccountId,
                      payoutPreference: "instant",
                      instantPayoutCard: result.instantPayoutCard || null,
                    }
                  : u
              ),
            }));
            setShowInstantPayoutCard(false);
            notify(
              `✅ Instant payout debit ···· ${result.instantPayoutCard?.last4 || ""} saved`,
            );
          }}
          onClose={() => setShowInstantPayoutCard(false)}
        />
      )}
      {paymentSheet && (
        <PaymentSheetModal
          title={
            paymentSheet.mode === "topup"
              ? "Pay trade top-up"
              : paymentSheet.mode === "label_trade_fee" || paymentSheet.mode === "trade_fee"
              ? "Pay trade fee + label"
              : "Pay with card"
          }
          subtitle={
            paymentSheet.mode === "topup"
              ? (paymentSheet.subtitleNote || "Held in escrow until both figures deliver. In Hand keeps 5%.")
              : paymentSheet.mode === "label_trade_fee"
              ? "Trade fee + USPS label — paid together. Then we create your label automatically."
              : "Pay in-app with your card. Numbers go only to Stripe — never stored in In Hand."
          }
          amountCents={paymentSheet.amountCents}
          amountLabel={paymentSheet.amountLabel}
          breakdown={paymentSheet.breakdown || null}
          purpose={
            paymentSheet.mode === "purchase"
              ? "purchase"
              : paymentSheet.mode === "topup"
              ? "topup"
              : "trade_fee"
          }
          listingId={paymentSheet.listingId}
          requireShipping={!!paymentSheet.requireShipping}
          defaultShipping={paymentSheet.defaultShipping}
          metadata={paymentSheet.metadata || {}}
          savedPaymentMethods={
            paymentSheet.savedPaymentMethods?.length
              ? paymentSheet.savedPaymentMethods
              : myUser?.paymentMethods || []
          }
          onSuccess={async (paymentIntent) => {
            const mode = paymentSheet.mode;
            const pending = paymentSheet.pendingLabel;
            const pendingAccept = paymentSheet.pendingAccept || pendingAcceptProposal;
            setPaymentSheet(null);
            if (mode === "purchase") {
              notify("✅ Payment submitted — order appears after Stripe confirms");
              setTimeout(() => { if (supabase) reloadFromSupabase?.(); }, 2500);
              setTab("shipping");
            } else if (mode === "topup") {
              notify("✅ Top-up paid — completing trade…");
              const agreed = pendingAccept
                ? { ...pendingAccept, topupPaidAt: new Date().toISOString(), topupPaymentIntentId: paymentIntent?.id, topupStatus: "paid" }
                : null;
              setPendingAcceptProposal(null);
              if (agreed) {
                const ok = await executeTradeSwap(agreed);
                if (ok) {
                  setTradeGuide({ proposal: agreed });
                  notify("🤝 Trade accepted — next: generate your label in Ship");
                }
              } else {
                setTab("trades");
              }
            } else if (mode === "label_trade_fee") {
              if (!pending?.shipment) {
                notify("✅ Trade fee paid — open Ship to generate your label");
                setTab("shipping");
                return;
              }
              notify("✅ Fee paid — creating your USPS label…");
              try {
                await markShipmentTradeFeePaid(pending.shipment, paymentIntent?.id);
                await generateLabelAfterFee(pending.shipment, pending);
              } catch (err) {
                console.error("In Hand: post-fee label failed", err);
                notify(`❌ Fee paid, but label failed: ${err?.message || "try Generate Label again"}`);
                setTab("shipping");
              }
            } else if (mode === "trade_fee") {
              notify("✅ Trade fee paid — next: generate your shipping label");
              const proposal = tradeGuide?.proposal;
              setTradeGuide(null);
              if (proposal) openTradeShipping(proposal);
              else setTab("shipping");
            } else {
              notify("✅ Payment complete");
            }
          }}
          onClose={() => {
            setPaymentSheet(null);
            setPendingAcceptProposal(null);
          }}
        />
      )}
      {tradeGuide && (
        <TradeAcceptedGuide
          proposal={tradeGuide.proposal}
          cards={db.cards}
          tradeFee={TRADE_FEE}
          onPayFee={() => {
            refreshSavedCards().then((cardsOnFile) => {
              setPaymentSheet({
                mode: "trade_fee",
                listingId: tradeGuide.proposal?.targetCardId || null,
                amountCents: Math.round(TRADE_FEE * 100),
                amountLabel: `$${fmt(TRADE_FEE)}`,
                requireShipping: false,
                savedPaymentMethods: cardsOnFile,
                metadata: {
                  proposal_id: tradeGuide.proposal?.id || "",
                  purpose: "trade_fee",
                },
              });
            });
          }}
          onGoShip={() => {
            setTradeGuide(null);
            openTradeShipping(tradeGuide.proposal);
          }}
          onClose={() => setTradeGuide(null)}
        />
      )}
      {marketModal && <MarketValueModal card={marketModal} onClose={()=>setMarketModal(null)} />}
      {showAddressModal && <AddressModal addresses={myUser?.addresses||[]} onSave={handleSaveAddresses} onClose={()=>setShowAddressModal(false)} />}
      {showEditProfile && (
        <EditProfileModal
          user={myUser}
          initialTab={editProfileTab}
          onSave={handleSaveProfile}
          onExportData={handleExportMyData}
          onDeactivate={handleDeactivateAccount}
          onDeleteAccount={handleDeleteAccount}
          onClose={() => setShowEditProfile(false)}
        />
      )}
      {disputeModal && <DisputeModal txn={disputeModal.txn} shipment={disputeModal.shipment} disputeKind={disputeModal.disputeKind || "purchase"} onSubmit={handleSubmitDispute} onClose={()=>setDisputeModal(null)} />}
      {ratingModal && <RatingModal txn={ratingModal.txn} otherUser={ratingModal.otherUser} isBuyer={ratingModal.isBuyer} onSubmit={handleSubmitRating} onClose={()=>setRatingModal(null)} />}
      {showPackagingGuide && <PackagingGuideModal figureValue={addTrackingFor?.amount||0} onConfirm={()=>setShowPackagingGuide(false)} onClose={()=>setShowPackagingGuide(false)} />}
      {photoViewer && <PhotoViewer photos={photoViewer.photos} startIdx={photoViewer.startIdx||0} onClose={()=>setPhotoViewer(null)} />}
      {listingVideoModal && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.75)", zIndex:750, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }} onClick={()=>setListingVideoModal(null)}>
          <div style={{ background:"#111", borderRadius:16, maxWidth:560, width:"100%", overflow:"hidden", position:"relative", boxShadow:"0 20px 60px rgba(0,0,0,0.5)" }} onClick={(e)=>e.stopPropagation()}>
            <button type="button" aria-label="Close video" onClick={()=>setListingVideoModal(null)} style={{ position:"absolute", top:10, right:10, zIndex:2, width:36, height:36, borderRadius:"50%", border:"none", background:"rgba(255,255,255,0.2)", color:"#fff", fontSize:18, cursor:"pointer" }}>✕</button>
            {listingVideoModal.type === "iframe" ? (
              <div style={{ position:"relative", paddingTop:"56.25%", background:"#000" }}>
                <iframe title="Listing video" src={listingVideoModal.src} style={{ position:"absolute", inset:0, width:"100%", height:"100%", border:"none" }} allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen />
              </div>
            ) : (
              <video src={listingVideoModal.src} controls playsInline style={{ width:"100%", maxHeight:"70vh", display:"block" }} />
            )}
          </div>
        </div>
      )}
      {shareCard && <ShareModal card={shareCard} owner={getUser(shareCard.ownerId)} onOpenListingVideo={() => { const e = getListingVideoEmbed(shareCard.videoUrl); if (e) setListingVideoModal(e); }} onClose={()=>setShareCard(null)} />}
      {showNotifications && <NotificationCenter notifications={myNotifications} onMarkRead={markRead} onMarkAllRead={markAllRead} onClose={()=>setShowNotifications(false)} onNavigate={tab=>setTab(tab)} />}

      {/* TRACKING DETAIL MODAL */}
      {trackingModal && (() => {
        const s = trackingModal;
        const stepIdx = trackingStepIndex(s.status);
        return (
          <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:600,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
            <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 40px",width:"100%",maxWidth:430,maxHeight:"85vh",overflowY:"auto" }}>
              <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20 }}>
                <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>📦 Tracking</div>
                <button onClick={()=>setTrackingModal(null)} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
              </div>
              {/* Figure */}
              <div style={{ background:"#f9f9f9",borderRadius:16,padding:"12px 14px",marginBottom:16,display:"flex",alignItems:"center",gap:12 }}>
                <div style={{ fontSize:32 }}>📮</div>
                <div>
                  <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50" }}>{s.figureName}</div>
                  <div style={{ fontSize:11,color:"#aaa" }}>{s.carrier} · ${fmt(s.shippingCost)}</div>
                  {s.trackingNumber && <div style={{ fontSize:10,color:"#888",marginTop:2,fontFamily:"monospace" }}>{s.trackingNumber}</div>}
                </div>
              </div>
              {/* Progress bar */}
              <div style={{ marginBottom:20 }}>
                <div style={{ display:"flex",justifyContent:"space-between",marginBottom:8 }}>
                  {TRACKING_STEPS.map((step,i)=>(
                    <div key={step} style={{ textAlign:"center",flex:1 }}>
                      <div style={{ width:28,height:28,borderRadius:"50%",background:i<=stepIdx?"#2C3E50":"#E4EBF2",margin:"0 auto 4px",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,color:i<=stepIdx?"#fff":"#ccc",border:i===stepIdx?"3px solid #4A90D9":"none",transition:"all 0.3s" }}>
                        {i<stepIdx?"✓":i===stepIdx?"●":"○"}
                      </div>
                      <div style={{ fontSize:8,color:i<=stepIdx?"#2C3E50":"#ccc",fontWeight:i===stepIdx?800:600,lineHeight:1.2 }}>{step}</div>
                    </div>
                  ))}
                </div>
                <div style={{ height:3,background:"#E4EBF2",borderRadius:4,marginTop:4,position:"relative" }}>
                  <div style={{ height:"100%",background:"linear-gradient(90deg,#2C3E50,#4A90D9)",borderRadius:4,width:`${(stepIdx/4)*100}%`,transition:"width 0.5s" }} />
                </div>
              </div>
              {/* Events */}
              <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50",marginBottom:10 }}>Tracking History</div>
              {s.events.length===0 ? <div style={{ color:"#ccc",fontSize:12,textAlign:"center",padding:"20px 0" }}>No events yet — waiting for seller to ship</div>
                : [...s.events].reverse().map((ev,i)=>(
                <div key={i} style={{ display:"flex",gap:12,marginBottom:12,paddingBottom:12,borderBottom:i<s.events.length-1?"1px solid #EEF2F7":"none" }}>
                  <div style={{ width:8,height:8,borderRadius:"50%",background:i===0?"#00b894":"#ddd",marginTop:4,flexShrink:0 }} />
                  <div>
                    <div style={{ fontWeight:700,fontSize:12,color:"#2C3E50" }}>{ev.description}</div>
                    <div style={{ fontSize:10,color:"#aaa",marginTop:2 }}>{ev.location} · {ev.date}</div>
                  </div>
                </div>
              ))}
              {/* Auto-release status */}
              {s.status==="delivered" && !s.fundsReleased && s.deliveredAt && (() => {
                const hoursLeft = Math.max(0, 168 - (Date.now() - new Date(s.deliveredAt).getTime()) / 3600000);
                const hh = Math.floor(hoursLeft);
                const mm = Math.floor((hoursLeft - hh) * 60);
                return (
                  <div style={{ background:"#fff8e6",border:"2px solid #f9ca24",borderRadius:16,padding:"14px",marginTop:16,textAlign:"center" }}>
                    <div style={{ fontSize:32,marginBottom:6 }}>⏱️</div>
                    <div style={{ fontWeight:800,fontSize:15,color:"#2C3E50",marginBottom:4 }}>Funds auto-release in</div>
                    <div style={{ fontWeight:900,fontSize:28,color:"#f0932b",marginBottom:4 }}>{hh}h {mm}m</div>
                    <div style={{ fontSize:11,color:"#aaa" }}>Payment releases automatically to seller 7 days after delivery. No action needed.</div>
                  </div>
                );
              })()}
              {s.fundsReleased && (
                <div style={{ background:"#f0fff8",borderRadius:12,padding:"14px",textAlign:"center",marginTop:16 }}>
                  <div style={{ fontSize:28,marginBottom:4 }}>✅</div>
                  <div style={{ fontWeight:800,fontSize:14,color:"#00b894" }}>{s.autoReleased?"Funds auto-released to seller":"Funds released to seller"}</div>
                  <div style={{ fontSize:11,color:"#aaa",marginTop:4 }}>Transaction complete</div>
                </div>
              )}
              {/* Report a Problem — buyer only, within 7d of delivery */}
              {s.status==="delivered" && s.toUser===activeUserId && !s.fundsReleased && !s.disputeFrozen && (() => {
                const txn = db.transactions.find(t=>t.id===s.txnId);
                return txn ? (
                  <button onClick={()=>setDisputeModal({ txn, shipment:s, disputeKind:"purchase" })} style={{ width:"100%",background:"#fff0f0",border:"2px solid #ff6b6b",borderRadius:12,padding:"11px",fontWeight:800,fontSize:13,color:"#ff6b6b",cursor:"pointer",marginTop:10,display:"flex",alignItems:"center",justifyContent:"center",gap:6 }}>
                    🚨 Report a Problem
                  </button>
                ) : null;
              })()}
              {s.disputeFrozen && (
                <div style={{ background:"#fff0f0",border:"2px solid #ff6b6b",borderRadius:12,padding:"12px",marginTop:10,textAlign:"center" }}>
                  <div style={{ fontWeight:800,fontSize:13,color:"#ff6b6b" }}>🔒 Dispute in Progress</div>
                  <div style={{ fontSize:11,color:"#aaa",marginTop:4 }}>Escrow frozen — admin reviewing</div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* LABEL GENERATION MODAL */}
      {addTrackingFor && (() => {
        const s = addTrackingFor;
        const rate = getShippingRate(s.figureValue);
        const seller = getUser(s.fromUser);
        const buyer  = getUser(s.toUser);
        return <LabelModal shipment={s} rate={rate} seller={seller} buyer={buyer} sellerAddresses={myUser?.addresses||[]}
          onGenerate={(tn, extra) => { handleLabelCreated(s, tn, extra || {}); }}
          onClose={() => setAddTrackingFor(null)} />;
      })()}

      <aside className="inhand-sidebar" aria-label="Main navigation">
        <div className="inhand-sidebar-brand">
          <div className="inhand-brand-title">In Hand</div>
          <div className="inhand-brand-subtitle">Collector marketplace</div>
        </div>
        <nav className="inhand-sidebar-nav">
          {TOP_NAV_ITEMS.map(([id, label]) => (
            <button key={id} type="button" data-active={tab === id ? "true" : "false"} onClick={() => goToTab(id)}>
              {label}
            </button>
          ))}
          <div style={{ height: 1, background: "var(--ih-border)", margin: "8px 0" }} />
          {BOTTOM_NAV_ITEMS.map(([id, label]) => (
            <button key={id} type="button" data-active={tab === id ? "true" : "false"} onClick={() => goToTab(id)}>
              {label}
            </button>
          ))}
        </nav>
      </aside>

      <div className="inhand-app-body">
      {!(tab === "messages" && activeThread) && !detailListing && (
      <header className="inhand-header">
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:12, gap:8, minWidth:0 }}>
          <div className="inhand-brand-lockup">
            <div className="inhand-brand-logo">
              <img src={LOGO_IMG} alt="in-HAND™" />
            </div>
            <div className="inhand-brand-copy">
              <div className="inhand-brand-title">In Hand</div>
              <CyclingSubtitle />
            </div>
          </div>
          <div className="inhand-header-actions">
            {pendingIncoming > 0 && (
              <button type="button" onClick={()=>{ setTab("trades"); setTradesView("proposals"); }} className="inhand-pill" style={{ background:"#1f4f82", color:"#fff" }}>
                {pendingIncoming} incoming
              </button>
            )}
            <button type="button" onClick={() => setShowNotifications(true)} className="inhand-icon-button" aria-label="Notifications">
              <BellIcon />
              {unreadNotifCount > 0 && <span className="inhand-badge-dot">{unreadNotifCount > 9 ? "9+" : unreadNotifCount}</span>}
            </button>
            <button type="button" onClick={() => setTab("account")} className="inhand-icon-button" aria-label="Account" style={{ border:"none", padding:0 }}>
              <UserAvatar user={myUser} size={40} />
            </button>
          </div>
        </div>
        <div className="inhand-segmented">
          {TOP_NAV_ITEMS.map(([id, label]) => (
            <button key={id} type="button" data-active={tab === id ? "true" : "false"} onClick={() => goToTab(id)}>
              {label}
            </button>
          ))}
        </div>
      </header>
      )}

      {detailListing ? (
        <ListingDetailView
          card={detailListing}
          owner={detailListing.owner || getUser(detailListing.ownerId)}
          myVault={myTradeable}
          onBack={() => setDetailListing(null)}
          onSendProposal={({ offeredCardIds, topupSuggested }) => {
            handleSendTradeProposal({ targetCard: detailListing, offeredCardIds, topupSuggested });
            setDetailListing(null);
          }}
          onBuy={() => setCheckoutCard(detailListing)}
          onMessage={(text) => openThread(detailListing.ownerId, detailListing, text)}
          onOpenPhotos={() => detailListing.photos?.length && setPhotoViewer({ photos: detailListing.photos, startIdx: 0 })}
          onOpenVideo={() => { const e = getListingVideoEmbed(detailListing.videoUrl); if (e) setListingVideoModal(e); }}
        />
      ) : (
      <>
      {/* ── BROWSE ── */}
      {tab==="browse" && (
        <main className="inhand-main">
          <div className="inhand-search">
            <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search figures, lines, collectors" style={IS} />
          </div>
          {/* Brand filter */}
          <div className="inhand-chip-row">
            {ALL_BRANDS.map(brand => (
              <button key={brand} type="button" className="inhand-chip" data-active={brandFilter === brand ? "true" : "false"} onClick={() => { setBrandFilter(brand); setLineFilter("All"); }}>
                {brand}
              </button>
            ))}
          </div>
          {/* Line filter — shows only lines for selected brand */}
          {brandFilter !== "All" && (
            <div style={{ display:"flex",gap:6,overflowX:"auto",paddingBottom:4,marginBottom:8 }}>
              <button onClick={()=>setLineFilter("All")} style={{ flexShrink:0,background:lineFilter==="All"?"#3A7BD5":"#EEF2F7",border:"1.5px solid",borderColor:lineFilter==="All"?"#3A7BD5":"#DCE6F0",borderRadius:20,padding:"4px 12px",fontSize:10,fontWeight:700,color:lineFilter==="All"?"#fff":"#888",cursor:"pointer" }}>All Lines</button>
              {getLinesForBrand(brandFilter).map(line=>(
                <button key={line} onClick={()=>setLineFilter(line)} style={{ flexShrink:0,background:lineFilter===line?"#3A7BD5":"#EEF2F7",border:"1.5px solid",borderColor:lineFilter===line?"#3A7BD5":"#DCE6F0",borderRadius:20,padding:"4px 12px",fontSize:10,fontWeight:700,color:lineFilter===line?"#fff":"#888",cursor:"pointer",whiteSpace:"nowrap" }}>{line}</button>
              ))}
            </div>
          )}
          <div style={{ display:"flex",alignItems:"center",gap:8,marginBottom:14,flexWrap:"wrap" }}>
            <div style={{ display:"flex",background:"#DCE6F0",borderRadius:10,padding:3,gap:2 }}>
              {[["all","All"],["trade","Trade"],["buy","Buy"]].map(([f,l])=><button key={f} onClick={()=>setTypeFilter(f)} style={{ background:typeFilter===f?"#fff":"transparent",border:"none",borderRadius:7,padding:"4px 9px",fontSize:11,fontWeight:700,color:typeFilter===f?"#2C3E50":"#aaa",cursor:"pointer" }}>{l}</button>)}
            </div>
            <div style={{ display:"flex",background:"#DCE6F0",borderRadius:10,padding:3,gap:2 }}>
              {[["match","% Match"],["value","$ Value"]].map(([s,l])=><button key={s} onClick={()=>setSortBy(s)} style={{ background:sortBy===s?"#fff":"transparent",border:"none",borderRadius:7,padding:"4px 9px",fontSize:11,fontWeight:700,color:sortBy===s?"#2C3E50":"#aaa",cursor:"pointer" }}>{l}</button>)}
            </div>
            <div style={{ marginLeft:"auto",display:"flex",background:"#DCE6F0",borderRadius:10,padding:3,gap:2 }}>
              {[["list","List"],["grid","Grid"]].map(([v,i])=><button key={v} onClick={()=>setViewMode(v)} style={{ background:viewMode===v?"#fff":"transparent",border:"none",borderRadius:7,padding:"4px 9px",fontSize:13,cursor:"pointer" }}>{i}</button>)}
            </div>
          </div>
          <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12 }}>
            <div style={{ fontSize:12,color:"#bbb",fontWeight:600 }}>{filtered.length} listings</div>
          </div>
          {filtered.length === 0 && (
            <div className="inhand-empty">
              <h3>No listings found</h3>
              <p>Try adjusting your filters or search for something else.</p>
              <button onClick={()=>{ setSearch(""); setLineFilter("All"); setTypeFilter("all"); }} style={{ background:"#2C3E50",border:"none",borderRadius:12,padding:"10px 22px",color:"#fff",fontWeight:700,fontSize:13,cursor:"pointer" }}>Clear Filters</button>
            </div>
          )}
          {viewMode==="list"
            ? filtered.map(card => {
                const { from } = lc(card.line); const sc=card.matchScore>=85?"#00b894":card.matchScore>=70?"#f9ca24":"#4A90D9";
                return (
                  <div key={card.id} className="inhand-listing-card" onClick={() => openListingDetail(card)} style={{ cursor: "pointer" }}>
                    <div style={{ display:"flex",gap:12,alignItems:"center" }}>
                      <FigureImage
                        card={card}
                        size={62}
                        borderRadius={16}
                        onClick={card.photos?.length>0?()=>setPhotoViewer({photos:card.photos,startIdx:0}):undefined}
                        onVideoOpen={() => { const e = getListingVideoEmbed(card.videoUrl); if (e) setListingVideoModal(e); }}
                      />
                      <div style={{ flex:1,minWidth:0 }}>
                        <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" }}>{card.name}</div>
                        <div style={{ fontSize:11,color:"#8a97a6",marginTop:1 }}>{card.brand ? `${card.brand} · ` : ""}{card.line}</div>
                        {card.description && <div style={{ fontSize:11,color:"#888",marginTop:3,lineHeight:1.4,display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical",overflow:"hidden" }}>{card.description}</div>}
                        <div style={{ display:"flex",gap:6,marginTop:6,alignItems:"center",flexWrap:"wrap" }}>
                          <span style={{ fontSize:10,fontWeight:800,background:condBg(card.isNew),color:condColor(card.isNew),borderRadius:6,padding:"2px 8px" }}>{condLabel(card.isNew)}</span>
                          <span style={{ fontSize:13,fontWeight:800,color:from }}>${card.value}</span>
                          <MarketBadge name={card.name} value={card.value} isNew={card.isNew} mini />
                          {card.wantsTrade && <span style={{ fontSize:10,fontWeight:600,background:"#edf7f2",color:"#1f7a5c",borderRadius:999,padding:"2px 8px" }}>Trade</span>}
                          {card.wantsBuy && <span style={{ fontSize:10,fontWeight:600,background:"#fbf4df",color:"#9a6700",borderRadius:999,padding:"2px 8px" }}>Buy</span>}
                        </div>
                        {/* Market avg line */}
                        {(() => { const mv=getMarketValue(card.name); const tier=card.isNew?mv?.new:mv?.used; return tier ? (
                          <div onClick={()=>setMarketModal(card)} style={{ display:"flex",alignItems:"center",gap:5,marginTop:5,cursor:"pointer" }}>
                            <span style={{ fontSize:10,color:"#aaa" }}>{condLabel(card.isNew)} avg <strong style={{color:"#555"}}>${tier.avg}</strong></span>
                            <span style={{ fontSize:10,color:"#3A7BD5",fontWeight:700 }}>· See chart →</span>
                          </div>
                        ) : null; })()}
                      </div>
                      <div style={{ textAlign:"center",flexShrink:0 }}>
                        <div style={{ width:40,height:40,borderRadius:"50%",background:`conic-gradient(${sc} ${card.matchScore*3.6}deg,#E4EBF2 0)`,display:"flex",alignItems:"center",justifyContent:"center",boxShadow:`0 0 0 2px #fff,0 0 0 3px ${sc}33` }}><div style={{ width:30,height:30,borderRadius:"50%",background:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontWeight:800,fontSize:11,color:sc }}>{card.matchScore}</div></div>
                        <div style={{ fontSize:8,color:"#ccc",fontWeight:700,marginTop:2 }}>MATCH</div>
                      </div>
                    </div>
                    <div style={{ display:"flex",alignItems:"center",gap:6,marginTop:10,paddingTop:10,borderTop:"1px solid #EEF2F7", flexWrap:"wrap" }}>
                      <UserAvatar user={card.owner} size={28} style={{ borderRadius:10, fontSize:10 }} />
                      <span style={{ fontSize:11,fontWeight:700,color:"#888" }}>{card.owner?.username}</span>
                      {card.owner?.verified && <VerifiedInHandBadge compact />}
                      <span style={{ fontSize:10,color:"#8a97a6" }}>Rating {card.owner?.rating}</span>
                      <div style={{ marginLeft:"auto",display:"flex",gap:6,flexWrap:"wrap",justifyContent:"flex-end" }}>
                        <button type="button" onClick={(e) => { e.stopPropagation(); setMarketModal(card); }} className="inhand-text-button">Market</button>
                        <button type="button" onClick={(e) => { e.stopPropagation(); setShareCard(card); }} className="inhand-text-button">Share</button>
                        {card.wantsTrade && <button type="button" onClick={() => openThread(card.owner?.id || card.ownerId, card)} className="inhand-text-button">Message</button>}
                        {card.wantsBuy&&<button type="button" onClick={(e)=>{ e.stopPropagation(); setCheckoutCard(card); }} style={{ background:"#2C3E50",border:"none",borderRadius:10,padding:"6px 14px",color:"#fff",fontWeight:700,fontSize:11,cursor:"pointer" }}>Buy ${card.value}</button>}
                      </div>
                    </div>
                  </div>
                );
              })
            : <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr",gap:10 }}>
                {filtered.map(card=>{
                  const {from,light}=lc(card.line); const sc=card.matchScore>=85?"#00b894":card.matchScore>=70?"#f9ca24":"#4A90D9";
                  return (
                    <div key={card.id} onClick={() => openListingDetail(card)} style={{ background:"#fff",borderRadius:18,overflow:"hidden",boxShadow:"0 2px 12px rgba(0,0,0,0.06)",border:"1px solid #E4EBF2",cursor:"pointer" }}>
                      <div style={{ background:light, height:130, position:"relative", overflow:"hidden" }}>
                        {card.photos?.length>0
                          ? <img src={card.photos[0]} alt={card.name} onClick={()=>setPhotoViewer({photos:card.photos,startIdx:0})} style={{ width:"100%", height:"100%", objectFit:"cover", cursor:"pointer" }} />
                          : <div style={{ width:"100%", height:"100%", display:"flex", alignItems:"center", justifyContent:"center", fontSize:52 }}>{card.image}</div>
                        }
                        {card.photos?.length>1 && <div style={{ position:"absolute", bottom:5, right:5, background:"rgba(0,0,0,0.55)", borderRadius:6, fontSize:9, color:"#fff", padding:"1px 5px", fontWeight:700 }}>+{card.photos.length-1}</div>}
                        {getListingVideoEmbed(card.videoUrl) && (
                          <button
                            type="button"
                            aria-label="Play listing video"
                            onClick={e => {
                              e.stopPropagation();
                              const emb = getListingVideoEmbed(card.videoUrl);
                              if (emb) setListingVideoModal(emb);
                            }}
                            style={{ position:"absolute", bottom:5, left:5, width:30, height:30, borderRadius:"50%", border:"none", background:"rgba(0,0,0,0.68)", color:"#fff", fontSize:11, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", paddingLeft:2, boxShadow:"0 2px 8px rgba(0,0,0,0.25)" }}
                          >
                            ▶
                          </button>
                        )}
                      </div>
                      <div style={{ padding:"12px" }}>
                        <div style={{ fontWeight:800,fontSize:12,color:"#2C3E50",lineHeight:1.3,marginBottom:3 }}>{card.name}</div>
                        <div style={{ fontSize:10,color:"#bbb",marginBottom:6 }}>{card.line}</div>
                        <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between" }}>
                          <span style={{ fontWeight:800,fontSize:13,color:from }}>${card.value}</span>
                          <div style={{ width:32,height:32,borderRadius:"50%",background:`conic-gradient(${sc} ${card.matchScore*3.6}deg,#E4EBF2 0)`,display:"flex",alignItems:"center",justifyContent:"center" }}><div style={{ width:22,height:22,borderRadius:"50%",background:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontWeight:800,fontSize:9,color:sc }}>{card.matchScore}</div></div>
                        </div>
                        <MarketBadge name={card.name} value={card.value} isNew={card.isNew} mini />
                        <div style={{ display:"flex",gap:6,marginTop:8 }}>
                          <button onClick={e=>{e.stopPropagation();setMarketModal(card);}} style={{ flex:1,background:"#EAF1FA",border:"none",borderRadius:8,padding:"5px",color:"#3A7BD5",fontWeight:700,fontSize:11,cursor:"pointer" }}>📊</button>
                          <button onClick={e=>{e.stopPropagation();setShareCard(card);}} style={{ flex:1,background:"#EEF2F7",border:"none",borderRadius:8,padding:"5px",color:"#555",fontWeight:700,fontSize:11,cursor:"pointer" }}>↗️</button>
                          {card.wantsBuy&&<button onClick={e=>{e.stopPropagation();setCheckoutCard(card);}} style={{ flex:2,background:"#2C3E50",border:"none",borderRadius:8,padding:"5px",color:"#fff",fontWeight:700,fontSize:11,cursor:"pointer" }}>Buy ${card.value}</button>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
          }
        </main>
      )}

      {/* ── MESSAGES ── */}
      {tab==="messages" && (
        <MessagingScreen
          threads={myThreads}
          activeThreadId={activeThread}
          setActiveThread={setActiveThread}
          currentUserId={activeUserId}
          getUser={getUser}
          onSend={sendMessage}
          onFlag={flagMessage}
        />
      )}

      {/* ── SHIPPING ── */}
      {tab==="shipping" && (
        <ShipTab
          shipments={db.shipments || []}
          transactions={db.transactions || []}
          cards={db.cards || []}
          activeUserId={activeUserId}
          getUser={getUser}
          fmt={fmt}
          tradeFee={TRADE_FEE}
          onLabelCreated={handleLabelCreated}
          onMarkShipped={handleMarkShipped}
          onTrack={(s) => setTrackingModal(s)}
          onOpenMessages={(otherId, card) => openThread(otherId, card)}
          onNotify={notify}
          onOpenAddresses={() => setShowAddressModal(true)}
          onAttachPhone={async (phone) => {
            const list = [...(myUser?.addresses || [])];
            if (!list.length) {
              throw new Error("Save a shipping address first (Account → Shipping Addresses)");
            }
            const idx = list.findIndex((a) => a.isDefault);
            const i = idx >= 0 ? idx : 0;
            list[i] = { ...list[i], phone };
            await handleSaveAddresses(list);
          }}
          onRequestTradeFeePayment={(shipment, addrs) => {
            const labelCost = Number(addrs?.labelCost ?? shipment.shippingCost ?? 0);
            const total = TRADE_FEE + labelCost;
            refreshSavedCards().then((cardsOnFile) => {
              setPaymentSheet({
                mode: "label_trade_fee",
                amountCents: Math.round(total * 100),
                amountLabel: `$${fmt(total)}`,
                breakdown: [
                  { label: "Trade fee", amountCents: Math.round(TRADE_FEE * 100) },
                  { label: "USPS shipping label", amountCents: Math.round(labelCost * 100) },
                ],
                requireShipping: false,
                savedPaymentMethods: cardsOnFile,
                metadata: {
                  purpose: "trade_fee",
                  shipment_id: shipment.id,
                },
                pendingLabel: { shipment, ...addrs },
              });
            });
          }}
        />
      )}

      {/* ── WALLET ── */}
      {tab==="wallet" && (
        <div style={{ flex:1,overflowY:"auto",padding:"20px 20px 90px" }}>
          <div style={{ display:"flex",alignItems:"center",gap:10,marginBottom:16 }}>
            <button onClick={()=>setTab("account")} style={{ background:"#E4EBF2",border:"none",borderRadius:10,padding:"6px 12px",fontSize:12,fontWeight:700,color:"#555",cursor:"pointer" }}>← Account</button>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>Wallet & Payments</div>
          </div>
          {/* Balance card */}
          <div style={{ background:"linear-gradient(135deg,#2C3E50,#2d2d4e)",borderRadius:24,padding:"28px 24px",marginBottom:20,position:"relative",overflow:"hidden" }}>
            <div style={{ position:"absolute",top:-20,right:-20,width:120,height:120,borderRadius:"50%",background:"rgba(255,255,255,0.04)" }} />
            <div style={{ position:"absolute",bottom:-30,left:-10,width:80,height:80,borderRadius:"50%",background:"rgba(255,255,255,0.03)" }} />
            <div style={{ fontSize:11,fontWeight:700,color:"rgba(255,255,255,0.5)",letterSpacing:1.5,marginBottom:8 }}>SALE EARNINGS</div>
            <div style={{ fontWeight:900,fontSize:42,color:"#fff",letterSpacing:-1,marginBottom:4 }}>${fmt(myUser?.walletBalance||0)}</div>
            <div style={{ fontSize:12,color:"rgba(255,255,255,0.45)" }}>{myUser?.username} · {myUser?.location}</div>
          </div>

          <div style={{ background:"#f0fff8",border:"1.5px solid #00b89433",borderRadius:16,padding:"14px 16px",marginBottom:20,fontSize:12,color:"#555",lineHeight:1.55 }}>
            <div style={{ fontWeight:800,color:"#00b894",marginBottom:6 }}>How your wallet works</div>
            <div style={{ marginBottom:6 }}>• <strong>Buy figures:</strong> pay with card at checkout (Stripe).</div>
            <div style={{ marginBottom:6 }}>• <strong>Get paid:</strong> after delivery, escrow releases to this balance.</div>
            <div>• <strong>Trade top-ups:</strong> optional cash to balance uneven swaps (held in escrow).</div>
            <div style={{ marginTop:10,fontSize:11,color:"#888" }}>Sale payouts: Account → Set up payouts (Instant debit or Standard bank).</div>
          </div>

          {/* Payment methods */}
          <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12 }}>
            <div style={{ fontWeight:800,fontSize:15,color:"#2C3E50" }}>Payment Methods</div>
            <button
              type="button"
              onClick={() => setSetupPaymentModal({ reason: "Add a card for buys and trade top-ups" })}
              style={{ background:"#2C3E50",border:"none",borderRadius:10,padding:"7px 12px",color:"#fff",fontWeight:700,fontSize:11,cursor:"pointer" }}
            >
              + Add card
            </button>
          </div>
          {(!myUser?.paymentMethods || myUser.paymentMethods.length === 0) && (
            <div style={{ background:"#fff8e6",border:"1px solid #f0932b44",borderRadius:14,padding:"14px 16px",marginBottom:12,fontSize:12,color:"#555",lineHeight:1.5 }}>
              No card on file. Add one to buy, propose trades, or accept trades with a cash top-up.
            </div>
          )}
          {(myUser?.paymentMethods || []).map(pm=>(
            <div key={pm.id || pm.stripePaymentMethodId} style={{ background:"#fff",borderRadius:16,padding:"14px 16px",marginBottom:10,boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",display:"flex",alignItems:"center",gap:12 }}>
              <div style={{ fontSize:28 }}>💳</div>
              <div style={{ flex:1 }}>
                <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50" }}>{(pm.brand || "Card").toString()} ···· {pm.last4}</div>
                {pm.expiry&&<div style={{ fontSize:11,color:"#aaa" }}>Expires {pm.expiry}</div>}
              </div>
              {pm.isDefault&&<span style={{ fontSize:9,background:"#e8fff6",color:"#00b894",borderRadius:6,padding:"2px 8px",fontWeight:700 }}>DEFAULT</span>}
            </div>
          ))}
          <button
            type="button"
            onClick={async () => {
              try {
                const { paymentMethods } = await syncPaymentMethods();
                setDb((d) => ({
                  ...d,
                  users: (d.users || []).map((u) =>
                    u.id === activeUserId ? { ...u, paymentMethods: paymentMethods || [] } : u
                  ),
                }));
                notify("✅ Payment methods refreshed");
              } catch (e) {
                notify(`❌ ${e?.message || "Could not refresh cards"}`);
              }
            }}
            style={{ width:"100%",background:"#EEF2F7",border:"none",borderRadius:12,padding:"11px",fontWeight:700,fontSize:12,color:"#555",cursor:"pointer",marginBottom:12 }}
          >
            Refresh from Stripe
          </button>
          <div style={{ background:"#EAF1FA",borderRadius:14,padding:"14px 16px",marginBottom:24,fontSize:12,color:"#555",lineHeight:1.55 }}>
            Cards are saved with <strong>Stripe</strong> (Apple Pay / card). In Hand never stores card numbers. Payouts for sales use <strong>Stripe Connect</strong> under Account → Set up payouts.
          </div>

          {/* Transaction history */}
          <div style={{ fontWeight:800,fontSize:15,color:"#2C3E50",marginBottom:12 }}>Transaction History</div>
          {myTxns.length===0 ? <div style={{ textAlign:"center",padding:"30px 0",color:"#ccc",fontSize:13 }}>No transactions yet</div>
            : myTxns.map(txn => {
              const isBuyer = txn.buyerId===activeUserId;
              const col = isBuyer?"#ff6b6b":"#00b894";
              const statusColor = txn.status==="completed"?"#00b894":txn.status==="in_escrow"?"#3A7BD5":txn.status==="disputed"?"#ff6b6b":"#f9ca24";
              const otherUserId = isBuyer ? txn.sellerId : txn.buyerId;
              const otherUser = getUser(otherUserId);
              const alreadyRated = (db.ratings||[]).some(r=>r.txnId===txn.id&&r.fromUserId===activeUserId);
              const shipment = (db.shipments||[]).find(s=>s.txnId===txn.id);
              const canDispute = isBuyer && txn.status==="in_escrow" && shipment?.status==="delivered" && !shipment?.disputeFrozen;
              const tradeDisputeOpen = txn.type==="trade" && (db.disputes||[]).some(d=>d.txnId===txn.id && d.status==="open");
              const canTradeDispute = txn.type==="trade" && txn.status==="completed" && !tradeDisputeOpen;
              const showActions = (txn.status==="completed" && !alreadyRated && otherUser) || canDispute || canTradeDispute;
              return (
                <div key={txn.id} style={{ background:"#fff",borderRadius:16,padding:"14px 16px",marginBottom:10,boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:`1px solid ${txn.status==="disputed"?"#ff6b6b22":"#E4EBF2"}` }}>
                  <div style={{ display:"flex",alignItems:"center",gap:12,marginBottom: showActions || tradeDisputeOpen ? 10 : 0 }}>
                    <div style={{ width:42,height:42,borderRadius:12,background:isBuyer?"#fff0f0":"#f0fff8",display:"flex",alignItems:"center",justifyContent:"center",fontSize:20,flexShrink:0 }}>{txn.type==="trade"?"🤝":(isBuyer?"🛒":"💸")}</div>
                    <div style={{ flex:1,minWidth:0 }}>
                      <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis" }}>{txn.cardName}</div>
                      <div style={{ fontSize:10,color:"#bbb",marginTop:2 }}>{txn.date} · {txn.type==="trade"?"Trade":(isBuyer?"Purchased":"Sold")} · {txn.method}</div>
                      <div style={{ display:"flex",gap:5,marginTop:4,alignItems:"center",flexWrap:"wrap" }}>
                        <span style={{ fontSize:9,background:`${statusColor}18`,color:statusColor,borderRadius:5,padding:"1px 7px",fontWeight:700 }}>{txn.status}</span>
                        {alreadyRated && <span style={{ fontSize:9,background:"#fff8e6",color:"#f9ca24",borderRadius:5,padding:"1px 7px",fontWeight:700 }}>⭐ Rated</span>}
                        {txn.status==="disputed" && <span style={{ fontSize:9,background:"#fff0f0",color:"#ff6b6b",borderRadius:5,padding:"1px 7px",fontWeight:700 }}>🔒 Escrow frozen</span>}
                        {tradeDisputeOpen && <span style={{ fontSize:9,background:"#fff0f0",color:"#ff6b6b",borderRadius:5,padding:"1px 7px",fontWeight:700 }}>🤝 Trade dispute open</span>}
                      </div>
                    </div>
                    <div style={{ textAlign:"right",flexShrink:0 }}>
                      <div style={{ fontWeight:900,fontSize:15,color:col }}>{isBuyer?"-":"+"}${isBuyer?txn.amount:fmt(txn.net)}</div>
                      {txn.fee>0&&<div style={{ fontSize:9,color:"#ccc" }}>fee ${fmt(txn.fee)}</div>}
                    </div>
                  </div>
                  {/* Action buttons */}
                  {showActions && (
                    <div style={{ display:"flex",gap:8,paddingTop:10,borderTop:"1px solid #EEF2F7" }}>
                      {txn.status==="completed" && !alreadyRated && otherUser && (
                        <button onClick={()=>setRatingModal({ txn, otherUser, isBuyer })} style={{ flex:1,background:"linear-gradient(135deg,#f9ca24,#f0932b)",border:"none",borderRadius:10,padding:"8px",fontWeight:800,fontSize:12,color:"#fff",cursor:"pointer" }}>
                          ⭐ Rate {otherUser.username.split("_")[0]}
                        </button>
                      )}
                      {canDispute && (
                        <button onClick={()=>setDisputeModal({ txn, shipment, disputeKind:"purchase" })} style={{ flex:1,background:"#fff0f0",border:"2px solid #ff6b6b",borderRadius:10,padding:"8px",fontWeight:700,fontSize:12,color:"#ff6b6b",cursor:"pointer" }}>
                          🚨 Report Problem
                        </button>
                      )}
                      {canTradeDispute && (
                        <button type="button" onClick={()=>setDisputeModal({ txn, shipment: null, disputeKind:"trade" })} style={{ flex:1,background:"#EAF1FA",border:"2px solid #3A7BD5",borderRadius:10,padding:"8px",fontWeight:700,fontSize:12,color:"#3A7BD5",cursor:"pointer" }}>
                          🤝 Trade issue
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          }
        </div>
      )}

      {/* ── TRADES ── */}
      {tab==="trades" && (
        <div className="inhand-page" style={{ flex:1,overflowY:"auto",padding:"20px 20px 100px" }}>
          <div style={{ display:"flex",background:"#fff",borderRadius:16,padding:5,gap:4,marginBottom:20,boxShadow:"0 2px 8px rgba(0,0,0,0.05)" }}>
            {[["proposals","🤝 Trades"],["purchases","📦 Purchases"]].map(([id,label])=>(
              <button key={id} type="button" onClick={()=>setTradesView(id)} style={{ flex:1,background:tradesView===id?"#2C3E50":"transparent",border:"none",borderRadius:12,padding:"11px",fontSize:12,fontWeight:800,color:tradesView===id?"#fff":"#aaa",cursor:"pointer" }}>{label}</button>
            ))}
          </div>

          {tradesView === "proposals" && (
            <>
              <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:20 }}>
                {[["Incoming", pendingIncoming, "#00b894"],["Sent", pendingSent, "#f0932b"],["Done", completedTrades, "#aaa"]].map(([label,n,c])=>(
                  <div key={label} style={{ background:"#fff",borderRadius:14,padding:"12px",textAlign:"center",boxShadow:"0 2px 8px rgba(0,0,0,0.05)" }}>
                    <div style={{ fontWeight:900,fontSize:22,color:c }}>{n}</div>
                    <div style={{ fontSize:10,color:"#aaa",fontWeight:600 }}>{label}</div>
                  </div>
                ))}
              </div>

              {myTradeProposals.filter((p) => p.status === "pending" || p.status === "pending_topup" || p.status === "completed").length === 0 ? (
                <div style={{ textAlign:"center",padding:"48px 20px",background:"#fff",borderRadius:20,border:"1px dashed #DCE6F0" }}>
                  <div style={{ fontSize:48,marginBottom:12 }}>🤝</div>
                  <div style={{ fontWeight:700,fontSize:15,color:"#2C3E50",marginBottom:6 }}>No trades yet</div>
                  <div style={{ fontSize:12,color:"#aaa",marginBottom:16 }}>Browse listings and tap ⇄ Trade to send a proposal.</div>
                  <button type="button" onClick={()=>setTab("browse")} style={{ background:"#2C3E50",border:"none",borderRadius:14,padding:"10px 22px",color:"#fff",fontWeight:700,fontSize:13,cursor:"pointer" }}>Browse Listings</button>
                </div>
              ) : myTradeProposals.filter((p) => p.status === "pending" || p.status === "pending_topup" || p.status === "completed").map((proposal) => {
                const isIncoming = proposal.receiverId === activeUserId && proposal.status === "pending";
                const isSent = proposal.proposerId === activeUserId && proposal.status === "pending";
                const isPendingTopup = proposal.status === "pending_topup";
                const iOweTopup = isPendingTopup && topupPayerIdForProposal(proposal) === activeUserId;
                const isDone = proposal.status === "completed";
                const otherId = proposal.proposerId === activeUserId ? proposal.receiverId : proposal.proposerId;
                const other = getUser(otherId);
                const targetCard = db.cards.find((c) => c.id === proposal.targetCardId);
                const offeredCards = proposal.offeredCardIds.map((id) => db.cards.find((c) => c.id === id)).filter(Boolean);
                const offeredTotal = offeredCards.reduce((s, c) => s + c.value, 0);
                const statusCfg = isDone
                  ? { label:"Trade complete", color:"#aaa", bg:"#f5f5f5", icon:"✅" }
                  : isPendingTopup
                    ? { label: iOweTopup ? "Pay top-up to finish" : "Waiting on top-up", color:"#f0932b", bg:"#fff8e6", icon:"💰" }
                  : isIncoming
                    ? { label:"They want to trade!", color:"#00b894", bg:"#f0fff8", icon:"🔔" }
                    : { label:"Awaiting response", color:"#f0932b", bg:"#fff8e6", icon:"⏳" };
                if (!targetCard) return null;
                return (
                  <div key={proposal.id} style={{ background:"#fff",borderRadius:20,padding:"16px",marginBottom:12,boxShadow:"0 2px 12px rgba(0,0,0,0.06)",border:`1px solid ${isIncoming?"#00b89433":"#E4EBF2"}` }}>
                    <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:14 }}>
                      <div style={{ background:statusCfg.bg,borderRadius:20,padding:"4px 12px",display:"flex",alignItems:"center",gap:5 }}>
                        <span style={{ fontSize:12 }}>{statusCfg.icon}</span>
                        <span style={{ fontSize:11,fontWeight:700,color:statusCfg.color }}>{statusCfg.label}</span>
                      </div>
                      {proposal.topupSuggested > 0 && (
                        <span style={{ fontSize:10,fontWeight:700,color:"#00b894",background:"#f0fff8",borderRadius:8,padding:"3px 8px" }}>💰 ${proposal.topupSuggested} top-up</span>
                      )}
                    </div>
                    <div style={{ display:"grid",gridTemplateColumns:"1fr auto 1fr",gap:10,alignItems:"center",marginBottom:14 }}>
                      <div style={{ background:"#EEF2F7",borderRadius:14,padding:"12px",textAlign:"center" }}>
                        <div style={{ fontSize:10,fontWeight:700,color:"#aaa",marginBottom:6 }}>{proposal.proposerId === activeUserId ? "YOU OFFER" : "THEY OFFER"}</div>
                        {offeredCards.map((f) => (
                          <div key={f.id} style={{ marginBottom:6 }}>
                            <FigureImage card={f} size={36} borderRadius={10} />
                            <div style={{ fontWeight:700,fontSize:10,color:"#2C3E50",marginTop:4 }}>{f.name}</div>
                            <div style={{ fontWeight:800,fontSize:12,color:"#2C3E50" }}>${f.value}</div>
                          </div>
                        ))}
                        {offeredCards.length > 1 && <div style={{ fontWeight:800,fontSize:12,color:"#2C3E50",borderTop:"1px solid #DCE6F0",paddingTop:6 }}>${offeredTotal} total</div>}
                      </div>
                      <div style={{ textAlign:"center",fontSize:22 }}>⇄</div>
                      <div style={{ background:"#EAF1FA",borderRadius:14,padding:"12px",textAlign:"center" }}>
                        <div style={{ fontSize:10,fontWeight:700,color:"#3A7BD5",marginBottom:6 }}>{proposal.receiverId === activeUserId ? "YOU GET" : "THEY GET"}</div>
                        <FigureImage card={targetCard} size={40} borderRadius={12} />
                        <div style={{ fontWeight:700,fontSize:11,color:"#2C3E50",marginTop:6 }}>{targetCard.name}</div>
                        <div style={{ fontWeight:800,fontSize:13,color:"#2C3E50" }}>${targetCard.value}</div>
                      </div>
                    </div>
                    <div style={{ display:"flex",alignItems:"center",gap:10,padding:"10px 12px",background:"#f9f9f9",borderRadius:12,marginBottom:12 }}>
                      <UserAvatar user={other} size={32} />
                      <div style={{ flex:1 }}>
                        <div style={{ fontWeight:700,fontSize:12,color:"#2C3E50",display:"flex",alignItems:"center",gap:5 }}>{other?.username} {other?.verified && <VerifiedInHandBadge compact />}</div>
                        <div style={{ fontSize:10,color:"#aaa" }}>⭐ {other?.rating}</div>
                      </div>
                      <button type="button" onClick={()=>openThread(otherId, targetCard)} style={{ background:"transparent",border:"none",fontSize:14,cursor:"pointer" }}>💬</button>
                    </div>
                    {isIncoming && (
                      <div style={{ display:"flex",gap:8,flexWrap:"wrap" }}>
                        <button type="button" onClick={()=>handleDeclineTradeProposal(proposal.id)} style={{ flex:1,minWidth:100,background:"#fff0f0",border:"2px solid #ff6b6b33",borderRadius:12,padding:"11px",fontWeight:700,fontSize:13,color:"#ff6b6b",cursor:"pointer" }}>Decline</button>
                        {proposal.topupSuggested > 0 && (proposal.topupCounterRound || 0) < 3 && (
                          <button type="button" onClick={()=>setCounterTopupFor(proposal)} style={{ flex:1,minWidth:100,background:"#EAF1FA",border:"none",borderRadius:12,padding:"11px",fontWeight:700,fontSize:12,color:"#3A7BD5",cursor:"pointer" }}>Counter</button>
                        )}
                        <button type="button" onClick={()=>handleAcceptTradeProposal(proposal)} style={{ flex:2,minWidth:140,background:"#2C3E50",border:"none",borderRadius:12,padding:"11px",fontWeight:800,fontSize:13,color:"#fff",cursor:"pointer" }}>✓ Accept Trade</button>
                      </div>
                    )}
                    {isSent && (
                      <div style={{ display:"flex",gap:8 }}>
                        <button type="button" onClick={()=>handleWithdrawTradeProposal(proposal.id)} style={{ flex:1,background:"#EEF2F7",border:"none",borderRadius:12,padding:"11px",fontWeight:700,fontSize:12,color:"#888",cursor:"pointer" }}>Withdraw</button>
                        <button type="button" onClick={()=>openThread(otherId, targetCard)} style={{ flex:2,background:"#EEF2F7",border:"none",borderRadius:12,padding:"11px",fontWeight:700,fontSize:12,color:"#3A7BD5",cursor:"pointer" }}>💬 Message</button>
                      </div>
                    )}
                    {isPendingTopup && (
                      <div style={{ display:"flex",flexDirection:"column",gap:8 }}>
                        <div style={{ textAlign:"center",fontSize:11,color:"#f0932b",fontWeight:700,lineHeight:1.4 }}>
                          {iOweTopup
                            ? `Pay $${fmt(proposal.topupAgreed || proposal.topupSuggested || 0)} top-up (escrow) to complete this trade`
                            : `Waiting for ${other?.username || "partner"} to pay the top-up`}
                        </div>
                        {iOweTopup ? (
                          <button type="button" onClick={()=>handlePayPendingTopup(proposal)} style={{ width:"100%",background:"linear-gradient(135deg,#2C3E50,#2d3561)",border:"none",borderRadius:12,padding:"12px",fontWeight:800,fontSize:13,color:"#fff",cursor:"pointer" }}>
                            💳 Pay top-up & complete trade
                          </button>
                        ) : null}
                        <button type="button" onClick={()=>handleDeclineTradeProposal(proposal.id)} style={{ width:"100%",background:"#fff0f0",border:"none",borderRadius:12,padding:"11px",fontWeight:700,fontSize:12,color:"#ff6b6b",cursor:"pointer" }}>
                          Cancel trade (refund top-up if paid)
                        </button>
                      </div>
                    )}
                    {isDone && (() => {
                      const myOutbound = (db.shipments || []).find(
                        (s) => s.id === `sh_trade_${proposal.id}_${proposal.proposerId === activeUserId ? "a" : "b"}`
                      ) || (db.shipments || []).find(
                        (s) => s.txnId && (db.transactions || []).some((t) => t.id === s.txnId && t.type === "trade" && t.cardName?.includes(targetCard.name)) && s.fromUser === activeUserId
                      ) || (db.shipments || []).find((s) => s.fromUser === activeUserId && !s.trackingNumber && (s.figureName === targetCard.name || (offeredCards.some((c) => s.figureName?.includes(c.name)))));
                      const needsLabel = !myOutbound || !myOutbound.trackingNumber;
                      return (
                        <div style={{ display:"flex",flexDirection:"column",gap:8 }}>
                          <div style={{ textAlign:"center",fontSize:11,color:"#00b894",fontWeight:700 }}>
                            {needsLabel ? "🤝 Trade accepted — time to ship" : "✅ Label created — ship when ready"}
                          </div>
                          {needsLabel ? (
                            <button type="button" onClick={()=>openTradeShipping(proposal)} style={{ width:"100%",background:"linear-gradient(135deg,#2C3E50,#2d3561)",border:"none",borderRadius:12,padding:"12px",fontWeight:800,fontSize:13,color:"#fff",cursor:"pointer" }}>
                              {myOutbound ? "🏷️ Generate Shipping Label" : "📦 Set up shipping labels"}
                            </button>
                          ) : (
                            <button type="button" onClick={()=>setTab("shipping")} style={{ width:"100%",background:"#EAF1FA",border:"none",borderRadius:12,padding:"11px",fontWeight:700,fontSize:12,color:"#3A7BD5",cursor:"pointer" }}>
                              Open Ship tab →
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </>
          )}

          {tradesView === "purchases" && (() => {
            const inTransit = myPurchases.filter((t) => {
              const s = (db.shipments || []).find((sh) => sh.txnId === t.id);
              return t.status === "in_escrow" || (s && s.status !== "delivered");
            }).length;
            const delivered = myPurchases.filter((t) => t.status === "completed").length;
            const totalSpent = myPurchases.reduce((s, t) => s + (t.amount || 0), 0);
            return (
              <>
                <div style={{ display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:20 }}>
                  {[["In Transit", inTransit, "#f0932b"],["Delivered", delivered, "#00b894"],["Spent", `$${fmt(totalSpent)}`, "#2C3E50"]].map(([label,n,c])=>(
                    <div key={label} style={{ background:"#fff",borderRadius:14,padding:"12px",textAlign:"center",boxShadow:"0 2px 8px rgba(0,0,0,0.05)" }}>
                      <div style={{ fontWeight:900,fontSize:label==="Spent"?16:22,color:c }}>{n}</div>
                      <div style={{ fontSize:10,color:"#aaa",fontWeight:600 }}>{label}</div>
                    </div>
                  ))}
                </div>
                {myPurchases.length === 0 ? (
                  <div style={{ textAlign:"center",padding:"48px 20px",background:"#fff",borderRadius:20,border:"1px dashed #DCE6F0" }}>
                    <div style={{ fontSize:48,marginBottom:12 }}>📦</div>
                    <div style={{ fontWeight:700,fontSize:15,color:"#2C3E50" }}>No purchases yet</div>
                    <button type="button" onClick={()=>setTab("browse")} style={{ marginTop:16,background:"#2C3E50",border:"none",borderRadius:14,padding:"10px 22px",color:"#fff",fontWeight:700,fontSize:13,cursor:"pointer" }}>Browse Listings</button>
                  </div>
                ) : myPurchases.map((txn) => {
                  const seller = getUser(txn.sellerId);
                  const shipment = (db.shipments || []).find((s) => s.txnId === txn.id);
                  const stepIdx = shipment ? trackingStepIndex(shipment.status) : 0;
                  const isDelivered = txn.status === "completed" || shipment?.status === "delivered";
                  const card = db.cards.find((c) => c.id === txn.cardId);
                  const alreadyRated = (db.ratings || []).some((r) => r.txnId === txn.id && r.fromUserId === activeUserId);
                  return (
                    <div key={txn.id} style={{ background:"#fff",borderRadius:20,padding:"16px",marginBottom:12,boxShadow:"0 2px 12px rgba(0,0,0,0.06)",border:"1px solid #E4EBF2" }}>
                      <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:14 }}>
                        <span style={{ fontSize:11,fontWeight:700,color:isDelivered?"#00b894":"#f0932b",background:isDelivered?"#f0fff8":"#fff8e6",borderRadius:20,padding:"4px 12px" }}>{isDelivered ? "📬 Delivered" : "📦 In Transit"}</span>
                        <span style={{ fontSize:10,color:"#ccc" }}>{txn.date}</span>
                      </div>
                      <div style={{ display:"flex",gap:12,alignItems:"center",marginBottom:14 }}>
                        {card ? <FigureImage card={card} size={56} borderRadius={14} /> : <div style={{ width:56,height:56,borderRadius:14,background:"#EEF2F7",display:"flex",alignItems:"center",justifyContent:"center",fontSize:28 }}>📦</div>}
                        <div style={{ flex:1 }}>
                          <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50" }}>{txn.cardName || card?.name || "Purchase"}</div>
                          <div style={{ fontSize:11,color:"#aaa" }}>{seller?.username}</div>
                          <div style={{ fontWeight:900,fontSize:16,color:"#2C3E50",marginTop:4 }}>${fmt(txn.amount)}</div>
                        </div>
                      </div>
                      {shipment && (
                        <div style={{ display:"flex",gap:4,marginBottom:12 }}>
                          {TRACKING_STEPS.map((_, i) => (
                            <div key={i} style={{ flex:1,height:4,borderRadius:4,background:i <= stepIdx ? "#2C3E50" : "#E4EBF2" }} />
                          ))}
                        </div>
                      )}
                      {!isDelivered && shipment && (
                        <div style={{ background:"#EAF1FA",borderRadius:10,padding:"8px 12px",marginBottom:12,fontSize:11,color:"#3A7BD5" }}>🔒 Payment held in escrow until delivery</div>
                      )}
                      <div style={{ display:"flex",gap:8 }}>
                        <button type="button" onClick={()=>openThread(txn.sellerId, card)} style={{ flex:1,background:"#EEF2F7",border:"none",borderRadius:12,padding:"10px",fontWeight:700,fontSize:12,color:"#555",cursor:"pointer" }}>💬 Message</button>
                        {shipment && <button type="button" onClick={()=>setTrackingModal(shipment)} style={{ flex:1,background:"#EEF2F7",border:"none",borderRadius:12,padding:"10px",fontWeight:700,fontSize:12,color:"#555",cursor:"pointer" }}>Track</button>}
                        {isDelivered && !alreadyRated && seller && (
                          <button type="button" onClick={()=>setRatingModal({ txn, otherUser: seller, isBuyer: true })} style={{ flex:1,background:"linear-gradient(135deg,#f9ca24,#f0932b)",border:"none",borderRadius:12,padding:"10px",fontWeight:800,fontSize:12,color:"#fff",cursor:"pointer" }}>⭐ Rate</button>
                        )}
                        {isDelivered && (
                          <button type="button" onClick={()=>setDisputeModal({ txn, shipment, disputeKind:"purchase" })} style={{ flex:1,background:"#fff0f0",border:"none",borderRadius:12,padding:"10px",fontWeight:700,fontSize:12,color:"#ff6b6b",cursor:"pointer" }}>🚨 Issue</button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </>
            );
          })()}
        </div>
      )}

      {/* ── VAULT ── */}
      {tab==="vault" && (
        <div style={{ flex:1,overflowY:"auto",padding:"20px 20px 80px" }}>
          {/* Inline photo editor modal */}
          {editingPhotos && (() => {
            const fig = myCards.find(c=>c.id===editingPhotos);
            if (!fig) return null;
            return (
              <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:600,display:"flex",alignItems:"flex-end",justifyContent:"center" }}>
                <div style={{ background:"#fff",borderRadius:"28px 28px 0 0",padding:"24px 20px 40px",width:"100%",maxWidth:430 }}>
                  <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:16 }}>
                    <div>
                      <div style={{ fontWeight:800,fontSize:17,color:"#2C3E50" }}>Edit Photos</div>
                      <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>{fig.name}</div>
                    </div>
                    <button onClick={()=>setEditingPhotos(null)} style={{ background:"#E4EBF2",border:"none",borderRadius:"50%",width:32,height:32,fontSize:16,cursor:"pointer" }}>✕</button>
                  </div>
                  <PhotoPicker
                    photos={fig.photos||[]}
                    onChange={newPhotos => setDb(d=>({...d, cards:d.cards.map(c=>c.id===fig.id?{...c,photos:newPhotos}:c)}))}
                    maxPhotos={4}
                  />
                  <div style={{ marginTop:16 }}>
                    <div style={{ fontSize:11, fontWeight:700, color:"#555", marginBottom:6 }}>Optional short video</div>
                    <div style={{ fontSize:10, color:"#aaa", marginBottom:8, lineHeight:1.4 }}>YouTube, Vimeo, or a direct link to an .mp4 or .webm file.</div>
                    <input value={vaultVideoDraft} onChange={e=>setVaultVideoDraft(e.target.value)} placeholder="https://…" style={IS} />
                    <Btn onClick={()=>handleSaveListingVideo(fig.id)} style={{ background:"#3A7BD5", color:"#fff", width:"100%", marginTop:10 }}>Save video link</Btn>
                  </div>
                  <Btn onClick={()=>handleSaveCardPhotos(fig.id, fig.photos||[])} style={{ background:"#2C3E50",color:"#fff",width:"100%",marginTop:14 }}>Save Photos</Btn>
                </div>
              </div>
            );
          })()}

          <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:4,gap:8,minWidth:0 }}>
            <div style={{ minWidth:0 }}>
              <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>🗃️ My Vault</div>
              <div style={{ fontSize:12,color:"#888",marginTop:4 }}>Your collection — photos, listing status & inventory</div>
            </div>
            <button type="button" onClick={()=>setShowAddCard(true)} style={{ background:"#2C3E50",border:"none",borderRadius:10,padding:"7px 14px",color:"#fff",fontWeight:700,fontSize:12,cursor:"pointer" }}>+ Add</button>
          </div>
          <div style={{ fontSize:12,color:"#bbb",marginBottom:12 }}>Total value: <strong style={{ color:"#2C3E50" }}>${myCards.reduce((s,f)=>s+f.value,0).toLocaleString()}</strong> · {myCards.length} figures</div>

          <div style={{ display:"flex",gap:6,overflowX:"auto",marginBottom:16,paddingBottom:2 }}>
            {[["all","All"],["trade","For trade"],["sale","For sale"],["private","Private"]].map(([id,label])=>(
              <button key={id} type="button" onClick={()=>setVaultFilter(id)} style={{ flexShrink:0,background:vaultFilter===id?"#2C3E50":"#EEF2F7",border:"none",borderRadius:20,padding:"6px 14px",fontSize:11,fontWeight:700,color:vaultFilter===id?"#fff":"#666",cursor:"pointer" }}>{label}</button>
            ))}
          </div>

          {/* Empty state */}
          {myCards.length === 0 && (
            <div style={{ textAlign:"center", padding:"48px 20px", background:"#fff", borderRadius:24, border:"2px dashed #DCE6F0" }}>
              <div style={{ fontSize:64, marginBottom:16 }}>🗃️</div>
              <div style={{ fontWeight:800, fontSize:20, color:"#2C3E50", marginBottom:8 }}>Your vault is empty</div>
              <div style={{ fontSize:13, color:"#aaa", lineHeight:1.6, marginBottom:24 }}>Add your first figure to start buying, selling and trading with collectors worldwide.</div>
              <button onClick={()=>setShowAddCard(true)} style={{ background:"linear-gradient(135deg,#4A90D9,#f0932b)", border:"none", borderRadius:16, padding:"14px 32px", color:"#fff", fontWeight:800, fontSize:15, cursor:"pointer", boxShadow:"0 4px 16px rgba(253,121,168,0.4)" }}>
                + Add Your First Figure
              </button>
              <div style={{ marginTop:20, display:"flex", justifyContent:"center", gap:16, flexWrap:"wrap" }}>
                {["📷 Add photos","💰 Set your price","⇄ Trade or sell"].map((t,i)=>(
                  <div key={i} style={{ fontSize:11, color:"#bbb", fontWeight:600 }}>{t}</div>
                ))}
              </div>
            </div>
          )}

          {vaultFiltered.length === 0 && myCards.length > 0 ? (
            <div style={{ textAlign:"center",padding:"32px 16px",color:"#aaa",fontSize:13 }}>No figures in this filter.</div>
          ) : vaultFiltered.map(fig=>{ const {from}=lc(fig.line); const inTrade = lockedTradeIds.has(fig.id); return (
            <div key={fig.id} className="inhand-vault-card">
              <div style={{ position:"relative", flexShrink:0 }}>
                <FigureImage card={fig} size={96} borderRadius={18} onClick={fig.photos?.length>0?()=>setPhotoViewer({photos:fig.photos,startIdx:0}):undefined} onVideoOpen={() => { const e = getListingVideoEmbed(fig.videoUrl); if (e) setListingVideoModal(e); }} />
                {inTrade
                  ? <div style={{ position:"absolute",top:-6,left:-6,background:"#f0932b",color:"#fff",fontSize:9,fontWeight:800,borderRadius:8,padding:"3px 7px",border:"2px solid #fff" }}>In Trade</div>
                  : fig.wantsTrade ? <div style={{ position:"absolute",top:-4,right:-4,width:14,height:14,background:"#00b894",borderRadius:"50%",border:"2px solid #fff" }} /> : null}
              </div>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontWeight:800,fontSize:16,color:"#2C3E50",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" }}>{fig.name}</div>
                <div style={{ fontSize:12,color:"#bbb",marginTop:2 }}>{fig.line}</div>
                {inTrade && <div style={{ fontSize:11,color:"#f0932b",fontWeight:700,marginTop:4 }}>Locked until this trade is accepted, declined, or withdrawn</div>}
                {fig.description && !inTrade && <div style={{ fontSize:12,color:"#888",marginTop:4,lineHeight:1.4 }}>{fig.description}</div>}
                <div style={{ display:"flex",gap:8,marginTop:8,alignItems:"center",flexWrap:"wrap" }}><span style={{ fontSize:11,fontWeight:800,background:condBg(fig.isNew),color:condColor(fig.isNew),borderRadius:6,padding:"3px 9px" }}>{condLabel(fig.isNew)}</span><span style={{ fontWeight:800,fontSize:16,color:from }}>${fig.value}</span></div>
              </div>
              <div style={{ display:"flex", flexDirection:"column", alignItems:"stretch", gap:7, minWidth:84 }}>
                <button
                  type="button"
                  onClick={() => setEditingCard(fig)}
                  style={{ background:"#2C3E50", border:"none", borderRadius:10, padding:"8px 10px", fontSize:11, fontWeight:800, color:"#fff", cursor:"pointer", whiteSpace:"nowrap", display:"flex", alignItems:"center", justifyContent:"center", gap:4 }}
                >
                  <span aria-hidden="true">✏️</span> Edit
                </button>
                <button type="button" disabled={inTrade} onClick={()=>handleToggleListing(fig.id,"wantsTrade")} style={{ background:fig.wantsTrade?"#e8fff6":"#EEF2F7", border:"none", borderRadius:10, padding:"7px 8px", fontSize:10, fontWeight:700, color:inTrade?"#aaa":(fig.wantsTrade?"#00b894":"#888"), cursor:inTrade?"not-allowed":"pointer", opacity:inTrade?0.6:1 }}>{inTrade?"In Trade":(fig.wantsTrade?"⇄ Trade on":"⇄ Trade off")}</button>
                <button type="button" disabled={inTrade} onClick={()=>handleToggleListing(fig.id,"wantsBuy")} style={{ background:fig.wantsBuy?"#fff8e6":"#EEF2F7", border:"none", borderRadius:10, padding:"7px 8px", fontSize:10, fontWeight:700, color:inTrade?"#aaa":(fig.wantsBuy?"#f0932b":"#888"), cursor:inTrade?"not-allowed":"pointer", opacity:inTrade?0.6:1 }}>{fig.wantsBuy?"💰 Sale on":"💰 Sale off"}</button>
                <button type="button" onClick={()=>setEditingPhotos(fig.id)} style={{ background:"#EAF1FA", border:"none", borderRadius:10, padding:"6px 8px", fontSize:10, fontWeight:700, color:"#3A7BD5", cursor:"pointer", whiteSpace:"nowrap" }}>
                  📷 {fig.photos?.length||0}
                </button>
                <button onClick={()=>setShareCard(fig)} style={{ background:"#EEF2F7", border:"none", borderRadius:10, padding:"6px 8px", fontSize:10, fontWeight:700, color:"#555", cursor:"pointer" }}>
                  ↗️
                </button>
              </div>
            </div>
          );})}
        </div>
      )}

      {/* ── DB ── */}
      {tab==="db" && (
        <div style={{ flex:1,overflowY:"auto",padding:"20px 20px 90px" }}>
          <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:16,gap:8,flexWrap:"wrap" }}>
            <div style={{ display:"flex",alignItems:"center",gap:10,minWidth:0 }}>
              <button onClick={()=>setTab("account")} style={{ background:"#E4EBF2",border:"none",borderRadius:10,padding:"6px 12px",fontSize:12,fontWeight:700,color:"#555",cursor:"pointer",flexShrink:0 }}>← Account</button>
              <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>🛡️ Admin Dashboard</div>
            </div>
            <button
              type="button"
              onClick={() => {
                if (supabase) reloadFromSupabase();
                else {
                  setDb({ users:SEED_USERS,cards:SEED_CARDS,transactions:SEED_TRANSACTIONS,shipments:SEED_SHIPMENTS,disputes:SEED_DISPUTES,ratings:SEED_RATINGS,messages:SEED_MESSAGES,notifications:SEED_NOTIFICATIONS,tradeProposals:[] });
                  notify("🔄 Reset");
                }
              }}
              style={{ background:"#fff0f0",border:"none",borderRadius:10,padding:"6px 12px",fontSize:11,fontWeight:700,color:"#ff6b6b",cursor:"pointer" }}
            >{supabase ? "Reload from cloud" : "Reset"}</button>
          </div>
          <div style={{ display:"grid",gridTemplateColumns:"repeat(4, minmax(0, 1fr))",gap:8,marginBottom:18 }}>
            {[["👥",db.users.length,"Users"],["🤖",db.cards.length,"Figures"],["💸",db.transactions.length,"Txns"],["🚨",(db.disputes||[]).filter(d=>d.status==="open").length,"Disputes"]].map(([icon,val,label])=>(
              <div key={label} style={{ background:"#fff",borderRadius:14,padding:"12px 8px",textAlign:"center",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2" }}>
                <div style={{ fontSize:20 }}>{icon}</div><div style={{ fontWeight:900,fontSize:18,color:"#2C3E50",lineHeight:1.2 }}>{val}</div><div style={{ fontSize:9,color:"#bbb",fontWeight:700 }}>{label}</div>
              </div>
            ))}
          </div>
          <div className="inhand-chip-row" style={{ background:"#DCE6F0",borderRadius:12,padding:4,marginBottom:16 }}>
            {[["users","👥 Users"],["cards","🤖 Figures"],["txns","💸 Txns"],["disputes","🚨 Disputes"],["rates","📦 Rates"]].map(([id,label])=>(
              <button key={id} onClick={()=>setAdminView(id)} style={{ flexShrink:0,background:adminView===id?"#fff":"transparent",border:"none",borderRadius:8,padding:"7px 10px",fontSize:10,fontWeight:adminView===id?800:600,color:adminView===id?"#2C3E50":"#aaa",cursor:"pointer",whiteSpace:"nowrap" }}>{label}</button>
            ))}
          </div>
          {adminView==="users" && (
            <div>
              <div style={{ display:"flex",justifyContent:"flex-end",marginBottom:12 }}>
                <button type="button" onClick={()=>setShowAddUser(true)} style={{ background:"#2C3E50",border:"none",borderRadius:10,padding:"7px 14px",color:"#fff",fontWeight:700,fontSize:12,cursor:"pointer" }}>+ Add User</button>
              </div>
              {db.users.map(user=>{ const uc=db.cards.filter(c=>c.ownerId===user.id); return (
                <div key={user.id} style={{ background:"#fff",borderRadius:16,padding:"14px",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",marginBottom:10 }}>
                  <div style={{ display:"flex",alignItems:"center",gap:12 }}>
                    <div style={{ width:44,height:44,borderRadius:"50%",background:"#E4EBF2",display:"flex",alignItems:"center",justifyContent:"center",fontSize:24,flexShrink:0 }}>{user.avatar}</div>
                    <div style={{ flex:1,minWidth:0 }}>
                      <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
                        <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50" }}>{user.username}</div>
                        {user.verified && <VerifiedInHandBadge compact />}
                      </div>
                      <div style={{ fontSize:10,color:"#bbb",marginTop:1 }}>{user.location} · {user.joined}</div>
                      <div style={{ display:"flex",gap:6,marginTop:4,flexWrap:"wrap" }}>
                        <span style={{ fontSize:10,background:"#fff8e6",color:"#f9ca24",borderRadius:6,padding:"1px 7px",fontWeight:700 }}>⭐ {user.rating}</span>
                        <span style={{ fontSize:10,background:"#E4EBF2",color:"#555",borderRadius:6,padding:"1px 7px",fontWeight:700 }}>{user.tradesCompleted} trades</span>
                        <span style={{ fontSize:10,background:"#e8fff6",color:"#00b894",borderRadius:6,padding:"1px 7px",fontWeight:700 }}>{uc.length} figures</span>
                        <span style={{ fontSize:10,background:"#f0fff8",color:"#00b894",borderRadius:6,padding:"1px 7px",fontWeight:700 }}>💰 ${fmt(user.walletBalance||0)}</span>
                        {user.flagCount>0 && <span style={{ fontSize:10,background:"#fff0f0",color:"#ff6b6b",borderRadius:6,padding:"1px 7px",fontWeight:700 }}>🚫 {user.flagCount} flags</span>}
                      </div>
                    </div>
                    <div style={{ display:"flex",flexDirection:"column",gap:6,flexShrink:0 }}>
                      <button type="button" onClick={()=>handleAdminToggleVerified(user.id, !user.verified)} style={{ background:user.verified?"#e8fff6":"#EEF2F7",border:"none",borderRadius:8,padding:"5px 10px",fontSize:10,fontWeight:700,color:user.verified?"#00b894":"#555",cursor:"pointer" }}>{user.verified?"✓ Verified":"Mark verified"}</button>
                      {user.id!==activeUserId && (
                        <button type="button" onClick={()=>handleAdminDeleteUser(user.id)} style={{ background:"#fff0f0",border:"none",borderRadius:8,padding:"5px 10px",fontSize:11,color:"#ff6b6b",cursor:"pointer",fontWeight:700 }}>del</button>
                      )}
                    </div>
                  </div>
                </div>
              );})}
            </div>
          )}
          {adminView==="cards" && (
            <div>
              <div style={{ display:"flex",justifyContent:"flex-end",marginBottom:12 }}><button onClick={()=>setShowAddCard(true)} style={{ background:"#2C3E50",border:"none",borderRadius:10,padding:"7px 14px",color:"#fff",fontWeight:700,fontSize:12,cursor:"pointer" }}>+ Add Card</button></div>
              {db.cards.map(card=>{ const {from,light}=lc(card.line); const owner=getUser(card.ownerId); return (
                <div key={card.id} style={{ background:"#fff",borderRadius:16,padding:"12px 14px",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",marginBottom:8,display:"flex",alignItems:"center",gap:12 }}>
                  <div style={{ width:48,height:48,borderRadius:12,background:light,display:"flex",alignItems:"center",justifyContent:"center",fontSize:28,flexShrink:0,overflow:"hidden" }}>
                    {isHttpImageUrl(card.image) || card.photos?.[0]
                      ? <img src={(card.photos?.[0] || card.image)} alt="" style={{ width:"100%", height:"100%", objectFit:"cover" }} />
                      : card.image}
                  </div>
                  <div style={{ flex:1,minWidth:0 }}>
                    <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50" }}>{card.name}</div>
                    <div style={{ fontSize:10,color:"#bbb" }}>{card.line} · {condLabel(card.isNew)} · <span style={{ color:from,fontWeight:800 }}>${card.value}</span></div>
                    <div style={{ display:"flex",gap:4,marginTop:4,flexWrap:"wrap",alignItems:"center" }}>
                      <span style={{ fontSize:9,background:"#E4EBF2",color:"#888",borderRadius:5,padding:"1px 6px",fontWeight:700, display:"inline-flex", alignItems:"center", gap:4 }}>{owner?.avatar} {owner?.username}{owner?.verified && <VerifiedInHandBadge compact />}</span>
                      {card.wantsTrade&&<span style={{ fontSize:9,background:"#e8fff6",color:"#00b894",borderRadius:5,padding:"1px 6px",fontWeight:700 }}>⇄</span>}
                      {card.wantsBuy&&<span style={{ fontSize:9,background:"#fff8e6",color:"#f0932b",borderRadius:5,padding:"1px 6px",fontWeight:700 }}>💰</span>}
                    </div>
                  </div>
                  <button onClick={()=>handleDeleteCard(card.id)} style={{ background:"#fff0f0",border:"none",borderRadius:8,padding:"5px 10px",fontSize:11,color:"#ff6b6b",cursor:"pointer",fontWeight:700,flexShrink:0 }}>del</button>
                </div>
              );})}
            </div>
          )}
          {adminView==="txns" && (
            <div>
              {db.transactions.length===0?<div style={{ textAlign:"center",padding:"40px 0",color:"#ccc" }}>No transactions</div>
                :db.transactions.map(txn=>{ const buyer=getUser(txn.buyerId); const seller=getUser(txn.sellerId); const statusColor=txn.status==="completed"?"#00b894":txn.status==="disputed"?"#ff6b6b":txn.status==="in_escrow"?"#3A7BD5":"#f9ca24"; return (
                  <div key={txn.id} style={{ background:"#fff",borderRadius:16,padding:"12px 14px",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",marginBottom:8 }}>
                    <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6 }}>
                      <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50",flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" }}>{txn.cardName}</div>
                      <span style={{ fontSize:9,background:`${statusColor}18`,color:statusColor,borderRadius:5,padding:"2px 8px",fontWeight:700,flexShrink:0,marginLeft:8 }}>{txn.status}</span>
                    </div>
                    <div style={{ display:"flex",gap:8,flexWrap:"wrap",alignItems:"center" }}>
                      <span style={{ fontSize:10,color:"#aaa", display:"inline-flex", alignItems:"center", gap:4 }}>{buyer?.avatar} {buyer?.username}{buyer?.verified && <VerifiedInHandBadge compact />}</span>
                      <span style={{ fontSize:10,color:"#ccc" }}>→</span>
                      <span style={{ fontSize:10,color:"#aaa", display:"inline-flex", alignItems:"center", gap:4 }}>{seller?.avatar} {seller?.username}{seller?.verified && <VerifiedInHandBadge compact />}</span>
                      <span style={{ fontSize:11,fontWeight:800,color:"#2C3E50",marginLeft:"auto" }}>${txn.amount}</span>
                      <span style={{ fontSize:10,color:"#ccc" }}>{txn.date}</span>
                    </div>
                  </div>
              );})}
            </div>
          )}

          {/* ── DISPUTES ADMIN ── */}
          {adminView==="disputes" && (
            <div>
              {(db.disputes||[]).length===0
                ? <div style={{ textAlign:"center",padding:"40px 0",color:"#ccc" }}><div style={{ fontSize:40,marginBottom:10 }}>✅</div><div style={{ fontWeight:700 }}>No disputes</div></div>
                : (db.disputes||[]).map(d => {
                  const raiser = getUser(d.raisedBy);
                  const against = getUser(d.againstUserId);
                  const statusColor = d.status==="open"?"#ff6b6b":d.status==="resolved"?"#00b894":"#f9ca24";
                  const reasonLabel = DISPUTE_REASONS?.find(r=>r.id===d.reason)?.label || d.reason;
                  const kind = d.disputeType === "trade" ? "trade" : "purchase";
                  return (
                    <div key={d.id} style={{ background:"#fff",borderRadius:16,padding:"14px",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:`1px solid ${statusColor}22`,marginBottom:10 }}>
                      <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:8,gap:8,flexWrap:"wrap" }}>
                        <div style={{ fontWeight:800,fontSize:13,color:"#2C3E50",flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" }}>{d.figureName}</div>
                        <div style={{ display:"flex",alignItems:"center",gap:6,flexShrink:0 }}>
                          <span style={{ fontSize:8,fontWeight:800,background:kind==="trade"?"#EAF1FA":"#f0fff8",color:kind==="trade"?"#3A7BD5":"#00b894",borderRadius:6,padding:"2px 8px",textTransform:"uppercase" }}>{kind}</span>
                          <span style={{ fontSize:9,background:`${statusColor}18`,color:statusColor,borderRadius:6,padding:"2px 8px",fontWeight:800 }}>{d.status.toUpperCase()}</span>
                        </div>
                      </div>
                      <div style={{ fontSize:11,color:"#555",marginBottom:6 }}><strong>{reasonLabel}</strong></div>
                      <div style={{ fontSize:11,color:"#aaa",marginBottom:10,lineHeight:1.4 }}>{d.detail}</div>
                      <div style={{ display:"flex",gap:8,alignItems:"center",marginBottom:d.status==="open"?10:0 }}>
                        <span style={{ fontSize:11,color:"#888" }}>{raiser?.avatar} {raiser?.username}</span>
                        <span style={{ fontSize:10,color:"#ccc" }}>vs</span>
                        <span style={{ fontSize:11,color:"#888" }}>{against?.avatar} {against?.username}</span>
                        <span style={{ fontSize:10,color:"#ccc",marginLeft:"auto" }}>{d.raisedAt}</span>
                      </div>
                      {d.status==="open" && (
                        <div style={{ display:"flex",gap:6,flexDirection:"column" }}>
                          {d.reason === "damaged" && (
                            <div style={{ background:"#fff8e6",border:"1.5px solid #f9ca24",borderRadius:10,padding:"10px 12px",marginBottom:4 }}>
                              <div style={{ fontWeight:700,fontSize:11,color:"#f0932b",marginBottom:4 }}>💔 Damage Claim Protocol</div>
                              <div style={{ fontSize:10,color:"#888",lineHeight:1.5,marginBottom:6 }}>1. Ask buyer to submit photos of figure + packaging + label<br/>2. Confirm damage is transit-related (not pre-existing)<br/>3. Seller files USPS claim at <strong>usps.com/help/claims.htm</strong><br/>4. USPS reimburses seller within 5–10 business days</div>
                              <button type="button" onClick={() => handleAdminResolveDispute(d, "usps_claim")} style={{ width:"100%",background:"#fff8e6",border:"2px solid #f9ca24",borderRadius:8,padding:"7px",fontWeight:700,fontSize:11,color:"#f0932b",cursor:"pointer" }}>📮 Resolve: USPS Insurance Claim</button>
                            </div>
                          )}
                          <div style={{ display:"flex",gap:6 }}>
                            <button type="button" onClick={() => handleAdminResolveDispute(d, "refund_full")} style={{ flex:1,background:"#f0fff8",border:"2px solid #00b894",borderRadius:10,padding:"7px",fontWeight:700,fontSize:11,color:"#00b894",cursor:"pointer" }}>✅ Full Refund</button>
                            <button type="button" onClick={() => handleAdminResolveDispute(d, "no_action")} style={{ flex:1,background:"#fff0f0",border:"2px solid #ff6b6b",borderRadius:10,padding:"7px",fontWeight:700,fontSize:11,color:"#ff6b6b",cursor:"pointer" }}>❌ Reject</button>
                          </div>
                        </div>
                      )}
                      {d.status==="resolved" && d.adminNote && (
                        <div style={{ background:"#f9f9f9",borderRadius:10,padding:"8px 10px",fontSize:11,color:"#888" }}>Admin: {d.adminNote}</div>
                      )}
                    </div>
                  );
                })
              }
            </div>
          )}
          {adminView==="rates" && (
            <div>
              <div style={{ fontWeight:800, fontSize:15, color:"#2C3E50", marginBottom:6 }}>Shipping rates</div>
              <div style={{ fontSize:12, color:"#888", marginBottom:14, lineHeight:1.5 }}>
                These amounts are charged to the buyer at checkout (by listing value). Save here to update the live app — no code change needed.
              </div>
              {!myUser?.isAdmin && (
                <div style={{ background:"#fff8e6", border:"1px solid #f9ca24", borderRadius:12, padding:"10px 12px", fontSize:12, color:"#9a6700", marginBottom:12 }}>
                  View only. Ask an admin to grant access (`is_admin` on your user) to save changes.
                </div>
              )}
              {(uspsRates || DEFAULT_USPS_RATES).map((r, i) => (
                <div key={i} style={{ background:"#fff", borderRadius:16, padding:14, border:"1px solid #E4EBF2", marginBottom:10 }}>
                  <div style={{ display:"grid", gridTemplateColumns:"minmax(0, 1fr) minmax(0, 1fr)", gap:8 }}>
                    <label style={{ fontSize:10, fontWeight:700, color:"#aaa" }}>Box label
                      <input value={r.label} disabled={!myUser?.isAdmin} onChange={(e) => setUspsRates((rows) => rows.map((row, j) => j === i ? { ...row, label: e.target.value } : row))} style={{ ...IS, marginTop:4 }} />
                    </label>
                    <label style={{ fontSize:10, fontWeight:700, color:"#aaa" }}>Up to value ($)
                      <input type="number" value={r.maxValue} disabled={!myUser?.isAdmin} onChange={(e) => setUspsRates((rows) => rows.map((row, j) => j === i ? { ...row, maxValue: Number(e.target.value) } : row))} style={{ ...IS, marginTop:4 }} />
                    </label>
                    <label style={{ fontSize:10, fontWeight:700, color:"#aaa" }}>Buyer pays ($)
                      <input type="number" step="0.01" value={r.price} disabled={!myUser?.isAdmin} onChange={(e) => setUspsRates((rows) => rows.map((row, j) => j === i ? { ...row, price: Number(e.target.value) } : row))} style={{ ...IS, marginTop:4 }} />
                    </label>
                    <label style={{ fontSize:10, fontWeight:700, color:"#aaa" }}>Insurance add-on ($)
                      <input type="number" step="0.01" value={r.insurance} disabled={!myUser?.isAdmin} onChange={(e) => setUspsRates((rows) => rows.map((row, j) => j === i ? { ...row, insurance: Number(e.target.value) } : row))} style={{ ...IS, marginTop:4 }} />
                    </label>
                  </div>
                  {myUser?.isAdmin && (uspsRates || []).length > 1 && (
                    <button type="button" onClick={() => setUspsRates((rows) => rows.filter((_, j) => j !== i))} style={{ marginTop:8, background:"#fff0f0", border:"none", borderRadius:8, padding:"6px 10px", fontSize:11, fontWeight:700, color:"#ff6b6b", cursor:"pointer" }}>Remove tier</button>
                  )}
                </div>
              ))}
              {myUser?.isAdmin && (
                <div style={{ display:"flex", gap:8, marginTop:4 }}>
                  <button type="button" onClick={() => setUspsRates((rows) => [...rows, { maxValue: 99999, label: "Large Flat Rate Box", price: 19.95, insurance: 0 }])} style={{ flex:1, background:"#EEF2F7", border:"none", borderRadius:12, padding:"12px", fontWeight:700, fontSize:13, color:"#2C3E50", cursor:"pointer" }}>+ Add tier</button>
                  <button type="button" disabled={ratesSaving} onClick={saveUspsRates} style={{ flex:1, background:"#2C3E50", border:"none", borderRadius:12, padding:"12px", fontWeight:800, fontSize:13, color:"#fff", cursor:"pointer" }}>{ratesSaving ? "Saving…" : "Save rates"}</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── FEES ── */}
      {tab==="fees" && (
        <div style={{ flex:1,overflowY:"auto",padding:"20px 20px 90px" }}>
          <div style={{ display:"flex",alignItems:"center",gap:10,marginBottom:16 }}>
            <button onClick={()=>setTab("account")} style={{ background:"#E4EBF2",border:"none",borderRadius:10,padding:"6px 12px",fontSize:12,fontWeight:700,color:"#555",cursor:"pointer" }}>← Account</button>
            <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50" }}>💸 Fees & Pricing</div>
          </div>

          {/* Hero */}
          <div style={{ background:"linear-gradient(135deg,#2C3E50,#3A7BD5)",borderRadius:20,padding:"24px",marginBottom:20,textAlign:"center" }}>
            <div style={{ fontSize:11,fontWeight:700,color:"rgba(255,255,255,0.6)",letterSpacing:1.5,marginBottom:8 }}>IN HAND PROMISE</div>
            <div style={{ fontWeight:800,fontSize:18,color:"#fff",lineHeight:1.4 }}>Simple, transparent fees.<br/>No hidden charges. Ever.</div>
          </div>

          {/* Sales fees */}
          <div style={{ fontWeight:700,fontSize:12,color:"#aaa",letterSpacing:1,marginBottom:10 }}>BUYING & SELLING</div>
          <div style={{ background:"#fff",borderRadius:18,overflow:"hidden",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",marginBottom:20 }}>
            {[
              { icon:"💰", title:"Sale — In Hand Fee", value:`${(PLATFORM_FEE*100).toFixed(0)}%`, sub:"Deducted from seller's payout on every sale. Buyer pays listed price.", color:"#00b894" },
              { icon:"📦", title:"Shipping — Buyer Pays", value:"USPS rates", sub:"Calculated automatically by item value. Small/Medium/Large flat rate box.", color:"#3A7BD5" },
              { icon:"🔒", title:"Escrow Protection", value:"Free", sub:"Payment held safely until delivery confirmed. Auto-releases 7 days after delivery. Dispute window is 7 days.", color:"#00b894" },
              { icon:"🛡️", title:"USPS Insurance",      value:"Included", sub:`First $100 covered free by USPS. Items over $100 get additional insurance added automatically to the label cost.`, color:"#3A7BD5" },
            ].map((item,i,arr)=>(
              <div key={item.title} style={{ padding:"16px",borderBottom:i<arr.length-1?"1px solid #f0f0f0":"none" }}>
                <div style={{ display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:5 }}>
                  <div style={{ display:"flex",gap:10,alignItems:"center" }}>
                    <span style={{ fontSize:22 }}>{item.icon}</span>
                    <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50" }}>{item.title}</div>
                  </div>
                  <div style={{ fontWeight:900,fontSize:16,color:item.color,flexShrink:0,marginLeft:8 }}>{item.value}</div>
                </div>
                <div style={{ fontSize:11,color:"#aaa",lineHeight:1.5,paddingLeft:32 }}>{item.sub}</div>
              </div>
            ))}
          </div>

          {/* Payout example */}
          <div style={{ background:"#f0fff8",border:"1.5px solid #00b89433",borderRadius:16,padding:"16px",marginBottom:20 }}>
            <div style={{ fontWeight:700,fontSize:13,color:"#00b894",marginBottom:12 }}>📊 Sale Example — $220 figure</div>
            {[
              ["Buyer pays",                          `$${fmt(220 + 220*PLATFORM_FEE + 14.65)}`],
              ["  Item price",                        "$220.00"],
              [`  In Hand fee (${(PLATFORM_FEE*100).toFixed(0)}%)`,`-$${fmt(220*PLATFORM_FEE)}`],
              ["  USPS Ground shipping",              "$14.65"],
              ["Seller receives",                     `$${fmt(220*(1-PLATFORM_FEE))}`],
            ].map(([l,v],i)=>(
              <div key={l} style={{ display:"flex",justifyContent:"space-between",marginBottom:i===0||i===3?8:5,paddingTop:i===3?8:0,borderTop:i===3?"1px solid #00b89433":"none" }}>
                <span style={{ fontSize:i===0||i===3?13:11,color:i===0||i===3?"#2C3E50":"#888",fontWeight:i===0||i===3?800:400 }}>{l}</span>
                <span style={{ fontSize:i===0||i===3?14:11,color:i===3?"#00b894":"#555",fontWeight:700 }}>{v}</span>
              </div>
            ))}
          </div>

          {/* Trade fees */}
          <div style={{ fontWeight:700,fontSize:12,color:"#aaa",letterSpacing:1,marginBottom:10 }}>TRADING</div>
          <div style={{ background:"#fff",borderRadius:18,overflow:"hidden",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",marginBottom:20 }}>
            {[
              { icon:"🤝", title:"Trade Fee", value:`$${fmt(TRADE_FEE)} each`, sub:"Flat $2.00 per party per trade. Covers payment processing and platform costs.", color:"#3A7BD5" },
              { icon:"📦", title:"Shipping — Split", value:"Each ships theirs", sub:"Both traders ship their own figure. Each pays their own USPS Ground label.", color:"#3A7BD5" },
              { icon:"💛", title:"Sweetener Fee", value:`${(PLATFORM_FEE*100).toFixed(0)}% + $${fmt(TRADE_FEE)}`, sub:"If values differ, the party paying cash also pays 5% of the difference + the $2 trade fee.", color:"#f0932b" },
            ].map((item,i,arr)=>(
              <div key={item.title} style={{ padding:"16px",borderBottom:i<arr.length-1?"1px solid #f0f0f0":"none" }}>
                <div style={{ display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:5 }}>
                  <div style={{ display:"flex",gap:10,alignItems:"center" }}>
                    <span style={{ fontSize:22 }}>{item.icon}</span>
                    <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50" }}>{item.title}</div>
                  </div>
                  <div style={{ fontWeight:900,fontSize:14,color:item.color,flexShrink:0,marginLeft:8,textAlign:"right" }}>{item.value}</div>
                </div>
                <div style={{ fontSize:11,color:"#aaa",lineHeight:1.5,paddingLeft:32 }}>{item.sub}</div>
              </div>
            ))}
          </div>

          {/* Trade example */}
          <div style={{ background:"#EAF1FA",border:"1.5px solid #3A7BD533",borderRadius:16,padding:"16px",marginBottom:20 }}>
            <div style={{ fontWeight:700,fontSize:13,color:"#3A7BD5",marginBottom:12 }}>📊 Even Trade Example</div>
            {[
              ["You send your figure",   "Your USPS label cost"],
              ["They send their figure", "Their USPS label cost"],
              ["In Hand trade fee",      `$${fmt(TRADE_FEE)} each`],
              ["Total cost to you",      `$${fmt(TRADE_FEE)} + shipping label`],
            ].map(([l,v],i)=>(
              <div key={l} style={{ display:"flex",justifyContent:"space-between",marginBottom:i<3?6:0,paddingTop:i===3?8:0,borderTop:i===3?"1px solid #3A7BD533":"none" }}>
                <span style={{ fontSize:i===3?13:11,color:i===3?"#2C3E50":"#888",fontWeight:i===3?800:400 }}>{l}</span>
                <span style={{ fontSize:i===3?13:11,color:i===3?"#3A7BD5":"#555",fontWeight:700 }}>{v}</span>
              </div>
            ))}
          </div>

          {/* USPS rates reference */}
          <div style={{ fontWeight:700,fontSize:12,color:"#aaa",letterSpacing:1,marginBottom:10 }}>USPS GROUND RATES</div>
          <div style={{ background:"#fff",borderRadius:18,overflow:"hidden",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",marginBottom:20 }}>
            {(uspsRates || DEFAULT_USPS_RATES).map((r,i)=>(
              <div key={i} style={{ display:"flex",justifyContent:"space-between",alignItems:"center",padding:"13px 16px",borderBottom:i<(uspsRates || DEFAULT_USPS_RATES).length-1?"1px solid #f0f0f0":"none" }}>
                <div>
                  <div style={{ fontWeight:700,fontSize:12,color:"#2C3E50" }}>{r.label}</div>
                  <div style={{ fontSize:10,color:"#aaa",marginTop:2 }}>Items up to ${i===(uspsRates || DEFAULT_USPS_RATES).length-1?"any value":r.maxValue}</div>
                </div>
                <div style={{ fontWeight:900,fontSize:15,color:"#3A7BD5" }}>${Number(r.price).toFixed(2)}</div>
              </div>
            ))}
          </div>

          {/* Footer note */}
          <div style={{ background:"#f9f9f9",borderRadius:14,padding:"14px",fontSize:11,color:"#aaa",lineHeight:1.6,textAlign:"center" }}>
            Fees are subject to change. You'll always be notified before any changes take effect. In Hand never charges listing fees — you only pay when a transaction completes.
          </div>
        </div>
      )}

      {/* ── EMAIL TEMPLATES ── */}
      {tab==="emails" && <EmailTemplatesScreen onBack={()=>setTab("account")} />}

      {/* ── ACCOUNT ── */}
      {tab==="account" && (
        <div style={{ flex:1,overflowY:"auto",padding:"20px 20px 90px" }}>
          <div style={{ fontWeight:800,fontSize:18,color:"#2C3E50",marginBottom:4 }}>👤 Account</div>
          <div style={{ fontSize:12,color:"#888",marginBottom:16,lineHeight:1.5 }}>Profile, settings & shortcuts. Manage figures in <strong>Vault</strong>, swaps in <strong>Trades</strong>.</div>

          {/* Profile card */}
          <div style={{ background:"linear-gradient(135deg,#2C3E50,#2d3561)",borderRadius:24,padding:"24px",marginBottom:20,position:"relative",overflow:"hidden" }}>
            <div style={{ position:"absolute",top:-20,right:-20,width:120,height:120,borderRadius:"50%",background:"rgba(255,255,255,0.04)" }} />
            <div style={{ display:"flex",alignItems:"center",gap:14,marginBottom:18 }}>
              <div style={{ width:56,height:56,borderRadius:"50%",background:"rgba(255,255,255,0.1)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:28,border:"2px solid rgba(255,255,255,0.2)" }}>{myUser?.avatar}</div>
              <div>
                <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
                  <div style={{ fontWeight:800,fontSize:18,color:"#fff",lineHeight:1.1 }}>{myUser?.username}</div>
                  {myUser?.verified && <VerifiedInHandBadge compact />}
                </div>
                <div style={{ fontSize:11,color:"rgba(255,255,255,0.5)",marginTop:3 }}>{myUser?.location} · since {myUser?.joined}</div>
                <div style={{ display:"flex",gap:8,marginTop:6 }}>
                  <span style={{ fontSize:10,background:"rgba(255,255,255,0.1)",color:"#ffd93d",borderRadius:6,padding:"2px 8px",fontWeight:700 }}>⭐ {myUser?.rating}</span>
                  <span style={{ fontSize:10,background:"rgba(255,255,255,0.1)",color:"rgba(255,255,255,0.7)",borderRadius:6,padding:"2px 8px",fontWeight:700 }}>{myUser?.tradesCompleted} trades</span>
                </div>
              </div>
            </div>
            {/* Wallet balance inline */}
            <div style={{ background:"rgba(255,255,255,0.08)",borderRadius:16,padding:"14px 16px",display:"flex",alignItems:"center",justifyContent:"space-between" }}>
              <div>
                <div style={{ fontSize:10,color:"rgba(255,255,255,0.5)",fontWeight:700,letterSpacing:1 }}>SALE EARNINGS</div>
                <div style={{ fontWeight:900,fontSize:26,color:"#fff",letterSpacing:-0.5 }}>${fmt(myUser?.walletBalance||0)}</div>
              </div>
              <button onClick={()=>setTab("wallet")} style={{ background:"rgba(255,255,255,0.15)",border:"1px solid rgba(255,255,255,0.2)",borderRadius:12,padding:"8px 16px",color:"#fff",fontWeight:700,fontSize:12,cursor:"pointer" }}>Manage →</button>
            </div>
          </div>

          {/* Seller payouts — Instant debit vs Standard bank */}
          <div className="inhand-payouts-cta">
            <div style={{ fontSize:11, fontWeight:700, letterSpacing:1, opacity:0.85, marginBottom:6 }}>SELLER PAYOUTS</div>
            <div style={{ fontWeight:800, fontSize:18, marginBottom:6 }}>Set up payouts</div>
            <div style={{ fontSize:12, lineHeight:1.5, opacity:0.92, marginBottom:14 }}>
              Choose how you get paid after escrow releases. Both use Stripe — pick Instant or Standard.
            </div>
            <button
              type="button"
              onClick={() => setShowInstantPayoutCard(true)}
              style={{
                width: "100%",
                background: myUser?.payoutPreference === "instant" ? "#e8fff6" : "#fff",
                border: myUser?.payoutPreference === "instant" ? "2px solid #00b894" : "none",
                borderRadius: 14,
                padding: "14px 16px",
                color: "#0d5c4a",
                fontWeight: 800,
                fontSize: 14,
                cursor: "pointer",
                marginBottom: 10,
                textAlign: "left",
              }}
            >
              <div>⚡ Instant payout — debit card</div>
              <div style={{ fontWeight:600, fontSize:11, opacity:0.85, marginTop:4, lineHeight:1.4 }}>
                {myUser?.instantPayoutCard?.last4
                  ? `Saved ···· ${myUser.instantPayoutCard.last4} · ~30 min · Stripe 1% fee`
                  : "Enter debit card in-app · ~30 min · Stripe 1% fee (you pay)"}
              </div>
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  if (myUser?.instantPayoutCard) {
                    await setPayoutPreference("standard");
                    setDb((d) => ({
                      ...d,
                      users: (d.users || []).map((u) =>
                        u.id === activeUserId ? { ...u, payoutPreference: "standard" } : u
                      ),
                    }));
                  }
                } catch {
                  /* continue to Connect */
                }
                handleConnectPayouts();
              }}
              style={{
                width: "100%",
                background: myUser?.payoutPreference !== "instant" ? "#e8fff6" : "#fff",
                border: myUser?.payoutPreference !== "instant" ? "2px solid #00b894" : "none",
                borderRadius: 14,
                padding: "14px 16px",
                color: "#0d5c4a",
                fontWeight: 800,
                fontSize: 14,
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              <div>🏦 Standard payout — bank account</div>
              <div style={{ fontWeight:600, fontSize:11, opacity:0.85, marginTop:4, lineHeight:1.4 }}>
                {myUser?.stripeAccountId
                  ? "Stripe Connect · free · ~2 business days"
                  : "Bank via Stripe Connect Express · free · ~2 business days"}
              </div>
            </button>
          </div>

          {/* Quick links */}
          <div style={{ display:"flex",flexDirection:"column",gap:10,marginBottom:20 }}>
            {[
              { icon:"🗃️", label:"My Vault", sub:`${myCards.length} figures · $${myCards.reduce((s,f)=>s+f.value,0).toLocaleString()} total value`, tab:"vault", color:"#3A7BD5" },
              { icon:"💰", label:"Wallet & Payments", sub:`Earnings: $${fmt(myUser?.walletBalance||0)} · Card at checkout`, tab:"wallet", color:"#00b894" },
              { icon:"📦", label:"Shipping & Tracking", sub:`${(db.shipments||[]).filter(s=>s.fromUser===activeUserId||s.toUser===activeUserId).length} shipments`, tab:"shipping", color:"#f0932b" },
              { icon:"⭐", label:"My Ratings", sub:`${(db.ratings||[]).filter(r=>r.toUserId===activeUserId).length} reviews · avg ${myUser?.rating}`, action:()=>{ setTab("account"); setTimeout(()=>ratingsSectionRef.current?.scrollIntoView({ behavior:"smooth", block:"start" }), 80); }, color:"#f9ca24" },
            ].map(item => (
              <div key={item.label} onClick={item.action || (()=>setTab(item.tab))} style={{ background:"#fff",borderRadius:18,padding:"14px 16px",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",display:"flex",alignItems:"center",gap:14,cursor:"pointer",transition:"transform 0.15s" }}
                onMouseDown={e=>e.currentTarget.style.transform="scale(0.98)"}
                onMouseUp={e=>e.currentTarget.style.transform="scale(1)"}
              >
                <div style={{ width:44,height:44,borderRadius:14,background:`${item.color}15`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,flexShrink:0 }}>{item.icon}</div>
                <div style={{ flex:1 }}>
                  <div style={{ fontWeight:800,fontSize:14,color:"#2C3E50" }}>{item.label}</div>
                  <div style={{ fontSize:11,color:"#aaa",marginTop:2 }}>{item.sub}</div>
                </div>
                <div style={{ fontSize:18,color:"#ddd" }}>›</div>
              </div>
            ))}
          </div>

          {/* Settings section */}
          <div style={{ fontWeight:700,fontSize:12,color:"#bbb",letterSpacing:1,marginBottom:10 }}>SETTINGS</div>
          <div style={{ background:"#fff",borderRadius:18,overflow:"hidden",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",marginBottom:20 }}>
            {[
              { icon:"💸", label:"Fees & Pricing",     sub:"Sales 5% · Trades $2/party · Shipping split", action:()=>setTab("fees") },
              { icon:"✏️", label:"Edit Profile",        sub:`${myUser?.username} · ${myUser?.location||"Location not set"}`, action:()=>openEditProfile("profile") },
              { icon:"🎭", label:"Change Avatar",       sub:`Current: ${myUser?.avatar}`, action:()=>openEditProfile("avatar") },
              { icon:"⭐", label:"Wishlist Tags",       sub:myUser?.wishlist?.length ? myUser.wishlist.map(t=>`#${t}`).join(" ") : "None set — tap to add", action:()=>openEditProfile("wishlist") },
              { icon:"🏦", label:"Set up payouts", sub: myUser?.payoutPreference === "instant" && myUser?.instantPayoutCard?.last4 ? `Instant debit ···· ${myUser.instantPayoutCard.last4}` : myUser?.stripeAccountId ? "Standard bank · Stripe Connect" : "Instant debit or standard bank", action:()=>{ document.querySelector(".inhand-payouts-cta")?.scrollIntoView({ behavior:"smooth", block:"start" }); } },
              { icon:"📍", label:"Shipping Addresses",  sub: myUser?.addresses?.length ? myUser.addresses.map(a=>`${a.label}: ${a.street}`).join(" · ") : "No addresses saved", action:()=>setShowAddressModal(true) },
              { icon:"🔔", label:"Notifications",       sub:"Trade alerts, delivery updates", action:()=>setShowNotifications(true) },
              { icon:"🔒", label:"Privacy & Security",  sub:"Export data, deactivate, delete account", action:()=>openEditProfile("danger") },
              { icon:"📋", label:"Transaction History", sub:`${myTxns.length} transactions`, action:()=>setTab("wallet") },
              { icon:"🛡️", label:"Admin Dashboard",     sub:"Users, listings, disputes, ops tools", action:()=>setTab("db") },
              { icon:"📧", label:"Email Templates",     sub:"Transactional email previews", action:()=>setTab("emails") },
            ].map((item,i,arr) => (
              <div key={item.label} onClick={item.action} style={{ display:"flex",alignItems:"center",gap:12,padding:"14px 16px",borderBottom:i<arr.length-1?"1px solid #EEF2F7":"none",cursor:"pointer" }}
                onMouseEnter={e=>e.currentTarget.style.background="#fafafa"}
                onMouseLeave={e=>e.currentTarget.style.background="#fff"}
              >
                <span style={{ fontSize:20,width:28,textAlign:"center" }}>{item.icon}</span>
                <div style={{ flex:1 }}>
                  <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50" }}>{item.label}</div>
                  <div style={{ fontSize:11,color:"#aaa",marginTop:1 }}>{item.sub}</div>
                </div>
                <div style={{ fontSize:16,color:"#ddd" }}>›</div>
              </div>
            ))}
          </div>

          {/* Received Ratings */}
          {(db.ratings||[]).filter(r=>r.toUserId===activeUserId).length > 0 && (
            <>
              <div ref={ratingsSectionRef} style={{ fontWeight:700,fontSize:12,color:"#bbb",letterSpacing:1,marginBottom:10 }}>YOUR RATINGS</div>
              <div style={{ background:"#fff",borderRadius:18,overflow:"hidden",boxShadow:"0 2px 10px rgba(0,0,0,0.05)",border:"1px solid #E4EBF2",marginBottom:20 }}>
                {(db.ratings||[]).filter(r=>r.toUserId===activeUserId).map((r,i,arr)=>{
                  const from = getUser(r.fromUserId);
                  return (
                    <div key={r.id} style={{ padding:"14px 16px",borderBottom:i<arr.length-1?"1px solid #EEF2F7":"none" }}>
                      <div style={{ display:"flex",alignItems:"center",gap:10,marginBottom:6 }}>
                        <span style={{ fontSize:20 }}>{from?.avatar}</span>
                        <div style={{ flex:1 }}>
                          <div style={{ fontWeight:700,fontSize:13,color:"#2C3E50" }}>{from?.username}</div>
                          <div style={{ fontSize:10,color:"#aaa" }}>{r.date}</div>
                        </div>
                        <div style={{ display:"flex",gap:2 }}>{[1,2,3,4,5].map(s=><span key={s} style={{ fontSize:14,filter:s<=r.score?"none":"grayscale(1)" }}>⭐</span>)}</div>
                      </div>
                      {r.comment && <div style={{ fontSize:12,color:"#555",lineHeight:1.5,paddingLeft:30 }}>{r.comment}</div>}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* Sign out */}
          <button onClick={onSignOut} style={{ width:"100%",background:"#fff0f0",border:"none",borderRadius:14,padding:"13px",fontWeight:700,fontSize:13,color:"#ff6b6b",cursor:"pointer",marginTop:4 }}>
            Sign Out
          </button>
        </div>
      )}

      </>
      )}

      {counterTopupFor && (
        <CounterTopupModal
          proposal={counterTopupFor}
          onSubmit={(amount) => handleCounterTopup(counterTopupFor.id, amount)}
          onClose={() => setCounterTopupFor(null)}
        />
      )}

      {!(tab === "messages" && activeThread) && !detailListing && (
      <nav className="inhand-bottom-nav" aria-label="Primary">
        {BOTTOM_NAV_ITEMS.map(([id, label, icon]) => (
          <button key={id} type="button" data-active={tab === id ? "true" : "false"} onClick={() => goToTab(id)}>
            <span aria-hidden="true" style={{ position:"relative" }}>
              {icon}
              {id === "shipping" && shipActionCount > 0 && (
                <span style={{ position:"absolute", top:-6, right:-10, minWidth:16, height:16, borderRadius:8, background:"#ff6b6b", color:"#fff", fontSize:9, fontWeight:800, display:"inline-flex", alignItems:"center", justifyContent:"center", padding:"0 4px" }}>
                  {shipActionCount > 9 ? "9+" : shipActionCount}
                </span>
              )}
            </span>
            <span>{label}</span>
          </button>
        ))}
      </nav>
      )}
      </div>
    </div>
  );
}
