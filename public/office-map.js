/* FS-OFFICE-MAP 2026-12-19 — original top-down company office lobby.
   Idea developed from Hasan's reference screenshot (zones, seats, presence
   light, side controls, zoom); all artwork/code original, no external assets.
   Participants come from app.js (#emptyAvatars seats); this layer positions
   them in the office with a soft light halo + avatar/photo + name, speaking
   light, arrival glow, click-to-sit (broadcast via window.FSMOfficeMove),
   zoom +/- , pan/drag, home/fit, centre-on-me. */
(function(){
  "use strict";
  var W = 1200, H = 760;
  var viewport = document.getElementById("omapViewport");
  var world = document.getElementById("omapWorld");
  var scene = document.getElementById("omapScene");
  var seatsBox = document.getElementById("emptyAvatars");
  if (!viewport || !world || !scene || !seatsBox) return;

  function isEn(){ return document.documentElement.lang === "en"; }
  function L(ar, en){ return isEn() ? en : ar; }

  /* ---------- seats: x,y in world coords, zone key ---------- */
  var SEATS = [
    {x:600,y:452,z:"reception"},{x:512,y:452,z:"reception"},{x:688,y:452,z:"reception"},
    {x:150,y:318,z:"meeting"},{x:282,y:318,z:"meeting"},{x:150,y:442,z:"meeting"},{x:282,y:442,z:"meeting"},
    {x:918,y:318,z:"meeting"},{x:1050,y:318,z:"meeting"},{x:918,y:442,z:"meeting"},{x:1050,y:442,z:"meeting"},
    {x:800,y:600,z:"boardroom"},{x:935,y:600,z:"boardroom"},{x:1070,y:600,z:"boardroom"},
    {x:800,y:712,z:"boardroom"},{x:935,y:712,z:"boardroom"},{x:1070,y:712,z:"boardroom"},
    {x:150,y:640,z:"lounge"},{x:300,y:700,z:"lounge"},{x:430,y:640,z:"lounge"},
    {x:118,y:196,z:"desks"},{x:300,y:196,z:"desks"},{x:900,y:196,z:"desks"},{x:1082,y:196,z:"desks"},
    {x:600,y:238,z:"meeting"}
  ];
  var ZONES = [
    {z:"desks",     x:24,  y:24,  w:372, h:216, ar:"مكاتب الفريق",        en:"Team desks",     lx:210, ly:52},
    {z:"desks",     x:804, y:24,  w:372, h:216, ar:"مكاتب الفريق",        en:"Team desks",     lx:990, ly:52},
    {z:"meeting",   x:470, y:24,  w:260, h:216, ar:"طاولة اجتماع",        en:"Meeting table",  lx:600, ly:52},
    {z:"meeting",   x:24,  y:262, w:372, h:216, ar:"طاولات اجتماع",       en:"Meeting tables", lx:210, ly:290},
    {z:"reception", x:424, y:262, w:352, h:216, ar:"الاستقبال / اللوبي",  en:"Reception / Lobby", lx:600, ly:290},
    {z:"meeting",   x:804, y:262, w:372, h:216, ar:"طاولات اجتماع",       en:"Meeting tables", lx:990, ly:290},
    {z:"lounge",    x:24,  y:500, w:520, h:236, ar:"الاستراحة",           en:"Lounge",         lx:284, ly:528},
    {z:"boardroom", x:660, y:500, w:516, h:236, ar:"قاعة الاجتماعات",     en:"Boardroom",      lx:918, ly:528}
  ];

  /* ---------- original top-down office scene (SVG) ---------- */
  function desk(x,y,flip){
    var s = "";
    s += '<rect x="'+x+'" y="'+y+'" width="150" height="62" rx="8" fill="#e8e2d4" stroke="#b9ac8f" stroke-width="2"/>';
    s += '<rect x="'+(x+18)+'" y="'+(y+10)+'" width="52" height="34" rx="4" fill="#1c2b44"/>';
    s += '<rect x="'+(x+22)+'" y="'+(y+14)+'" width="44" height="26" rx="2" fill="#3f6ea8"/>';
    s += '<rect x="'+(x+82)+'" y="'+(y+16)+'" width="46" height="14" rx="3" fill="#cbbf9f"/>';
    s += '<rect x="'+(x+86)+'" y="'+(y+38)+'" width="30" height="16" rx="3" fill="#d9b45b" opacity=".75"/>';
    s += chair(x+75, y+96, flip);
    return s;
  }
  function chair(x,y,flip){
    return '<g transform="translate('+x+','+y+')'+(flip?' scale(1,-1)':'')+'">'
      + '<rect x="-24" y="-6" width="48" height="34" rx="12" fill="#5b7292" stroke="#3c506e" stroke-width="2"/>'
      + '<rect x="-24" y="-24" width="48" height="20" rx="9" fill="#48607f" stroke="#33465e" stroke-width="2"/>'
      + '<circle cx="0" cy="34" r="5" fill="#2c3d55"/></g>';
  }
  function plant(x,y,r){
    var s = '<circle cx="'+x+'" cy="'+y+'" r="'+(r*0.42)+'" fill="#8a6b4a"/>';
    for (var i=0;i<7;i++){
      var a = i/7*Math.PI*2, lx = x+Math.cos(a)*r*0.62, ly = y+Math.sin(a)*r*0.62;
      s += '<ellipse class="omap-leaf" cx="'+lx.toFixed(1)+'" cy="'+ly.toFixed(1)+'" rx="'+(r*0.52)+'" ry="'+(r*0.26)+'" fill="'+(i%2?'#3e7d4e':'#4c945e')+'" transform="rotate('+(a*180/Math.PI).toFixed(0)+' '+lx.toFixed(1)+' '+ly.toFixed(1)+')"/>';
    }
    return s;
  }
  function meetingTable(cx,cy){
    var s = '<rect x="'+(cx-105)+'" y="'+(cy-42)+'" width="210" height="84" rx="16" fill="#8a5a33" stroke="#6e4525" stroke-width="3"/>';
    s += '<rect x="'+(cx-92)+'" y="'+(cy-30)+'" width="184" height="60" rx="12" fill="#9c6a3d"/>';
    s += '<rect x="'+(cx-16)+'" y="'+(cy-12)+'" width="32" height="24" rx="3" fill="#f2ead8"/>';
    s += plant(cx-62,cy,17);
    s += chair(cx-66,cy-72,true)+chair(cx+66,cy-72,true)+chair(cx-66,cy+72,false)+chair(cx+66,cy+72,false);
    return s;
  }
  function buildScene(){
    var s = "";
    s += '<svg class="omap-svg" viewBox="0 0 '+W+' '+H+'" width="'+W+'" height="'+H+'" aria-hidden="true">';
    s += '<defs>'
      + '<pattern id="omapCarpet" width="46" height="46" patternUnits="userSpaceOnUse">'
      +   '<rect width="46" height="46" fill="#33415c"/><rect width="23" height="23" fill="#384863"/><rect x="23" y="23" width="23" height="23" fill="#384863"/>'
      +   '<path d="M0 45h46M45 0v46" stroke="#2a3850" stroke-width="2"/></pattern>'
      + '<pattern id="omapWood" width="90" height="26" patternUnits="userSpaceOnUse">'
      +   '<rect width="90" height="26" fill="#7d5a38"/><path d="M0 25h90M45 0v26" stroke="#68492c" stroke-width="2"/>'
      +   '<path d="M6 8c18-4 34 4 52 0M14 18c20-4 36 4 58 0" stroke="#8d683f" stroke-width="2" fill="none"/></pattern>'
      + '<linearGradient id="omapGlass" x1="0" y1="0" x2="1" y2="1">'
      +   '<stop offset="0" stop-color="#bfe0f2" stop-opacity=".55"/><stop offset=".5" stop-color="#8fc3e2" stop-opacity=".22"/><stop offset="1" stop-color="#bfe0f2" stop-opacity=".5"/></linearGradient>'
      + '<radialGradient id="omapGlow" cx=".5" cy=".5" r=".5">'
      +   '<stop offset="0" stop-color="#ffe9b0" stop-opacity=".20"/><stop offset="1" stop-color="#ffe9b0" stop-opacity="0"/></radialGradient>'
      + '</defs>';
    /* floor + zones */
    s += '<rect x="6" y="6" width="'+(W-12)+'" height="'+(H-12)+'" rx="18" fill="url(#omapCarpet)"/>';
    s += '<rect x="24" y="500" width="520" height="236" fill="url(#omapWood)" opacity=".92"/>';
    s += '<rect x="660" y="500" width="516" height="236" fill="url(#omapWood)" opacity=".92"/>';
    s += '<rect x="424" y="262" width="352" height="216" fill="#2c3d5c"/>';
    /* windows top + sides */
    for (var wx=40; wx<W-60; wx+=86){
      s += '<rect x="'+wx+'" y="10" width="72" height="16" rx="4" fill="#a8d4ec" stroke="#dfe9f2" stroke-width="2"/>';
      s += '<rect x="'+wx+'" y="10" width="72" height="16" rx="4" fill="url(#omapGlass)"/>';
    }
    s += '<rect x="10" y="520" width="16" height="190" rx="4" fill="#a8d4ec" opacity=".8"/>';
    s += '<rect x="'+(W-26)+'" y="520" width="16" height="190" rx="4" fill="#a8d4ec" opacity=".8"/>';
    /* glass partitions */
    s += '<g stroke="#cfe3f0" stroke-width="5" opacity=".65">'
      + '<path d="M396 24v216M804 24v216M24 240h372M804 240h372M424 262v216M776 262v216M544 500v236M660 500v236"/></g>';
    s += '<g stroke="#ffffff" stroke-width="1.6" opacity=".35">'
      + '<path d="M396 24v216M804 24v216M424 262v216M776 262v216"/></g>';
    /* desks cubicles */
    s += desk(43,66)+desk(225,66)+desk(825,66)+desk(1007,66);
    s += '<g stroke="#93a7bd" stroke-width="3" opacity=".8"><path d="M210 40v150M992 40v150"/></g>';
    /* centre round meeting */
    s += '<circle cx="600" cy="150" r="56" fill="#8a5a33" stroke="#6e4525" stroke-width="3"/><circle cx="600" cy="150" r="42" fill="#9c6a3d"/>';
    s += plant(600,150,18);
    s += chair(600,66,true)+chair(600,238,false)+chair(512,150,false)+chair(688,150,false);
    /* meeting tables */
    s += meetingTable(216,380)+meetingTable(984,380);
    /* reception: wall band + desk + logo plate (logo img overlaid in HTML) */
    s += '<rect x="470" y="300" width="260" height="58" rx="10" fill="#14263f" stroke="#d9b45b" stroke-width="2"/>';
    s += '<rect x="452" y="392" width="296" height="44" rx="20" fill="#e8e2d4" stroke="#b9ac8f" stroke-width="2"/>';
    s += '<rect x="452" y="392" width="296" height="14" rx="7" fill="#d9b45b"/>';
    s += plant(452,330,26)+plant(748,330,26);
    /* lounge */
    s += '<rect x="120" y="596" width="330" height="112" rx="14" fill="#31517a" stroke="#d9b45b" stroke-width="2" opacity=".95"/>';
    s += '<rect x="140" y="614" width="290" height="76" rx="10" fill="#3a5f8c"/>';
    s += '<rect x="70" y="548" width="230" height="64" rx="18" fill="#7d8fa8" stroke="#5b6d84" stroke-width="3"/>';
    s += '<rect x="86" y="560" width="60" height="40" rx="10" fill="#93a7bd"/><rect x="156" y="560" width="60" height="40" rx="10" fill="#93a7bd"/><rect x="226" y="560" width="60" height="40" rx="10" fill="#d9b45b" opacity=".8"/>';
    s += '<ellipse cx="185" cy="660" rx="66" ry="30" fill="#5b4632"/><ellipse cx="185" cy="654" rx="58" ry="24" fill="#6e563e"/>';
    s += '<circle cx="150" cy="640" r="34" fill="#d9b45b"/><circle cx="300" cy="700" r="34" fill="#c46a4a"/><circle cx="430" cy="640" r="34" fill="#5b8a72"/>';
    s += plant(492,556,30)+plant(60,700,26);
    /* boardroom */
    s += '<rect x="724" y="622" width="388" height="72" rx="18" fill="#6e4525" stroke="#54331a" stroke-width="3"/>';
    s += '<rect x="740" y="634" width="356" height="48" rx="12" fill="#7d5433"/>';
    s += '<rect x="896" y="640" width="44" height="32" rx="3" fill="#f2ead8"/>';
    s += plant(790,658,16)+plant(1046,658,16);
    s += chair(800,600,true)+chair(935,600,true)+chair(1070,600,true)+chair(800,712,false)+chair(935,712,false)+chair(1070,712,false);
    s += '<rect x="820" y="512" width="196" height="26" rx="5" fill="#dfe9f2" stroke="#93a7bd" stroke-width="2"/>';
    /* ambient light pools */
    s += '<circle class="omap-light" cx="216" cy="380" r="190" fill="url(#omapGlow)"/>';
    s += '<circle class="omap-light" cx="600" cy="370" r="210" fill="url(#omapGlow)"/>';
    s += '<circle class="omap-light" cx="918" cy="618" r="220" fill="url(#omapGlow)"/>';
    s += '<circle class="omap-light" cx="284" cy="618" r="200" fill="url(#omapGlow)"/>';
    /* outer wall */
    s += '<rect x="6" y="6" width="'+(W-12)+'" height="'+(H-12)+'" rx="18" fill="none" stroke="#dfe9f2" stroke-width="5"/>';
    s += '</svg>';
    scene.innerHTML = s;
    /* zone click targets + labels + reception logo */
    ZONES.forEach(function(zn){
      var b = document.createElement("button");
      b.type = "button"; b.className = "omap-zone"; b.dataset.zone = zn.z;
      b.style.left = zn.x+"px"; b.style.top = zn.y+"px"; b.style.width = zn.w+"px"; b.style.height = zn.h+"px";
      b.setAttribute("aria-label", zn.ar + " / " + zn.en);
      b.addEventListener("click", function(ev){ if (moved) return; ev.stopPropagation(); sitInZone(zn.z); });
      world.appendChild(b);
      var lab = document.createElement("div");
      lab.className = "omap-label"; lab.dataset.ar = zn.ar; lab.dataset.en = zn.en;
      lab.style.left = zn.lx+"px"; lab.style.top = zn.ly+"px";
      lab.textContent = L(zn.ar, zn.en);
      world.appendChild(lab);
    });
    var plate = document.createElement("div");
    plate.className = "omap-logo-plate";
    var img = document.createElement("img");
    img.className = "office-front-logo"; img.alt = "The Future Shield"; img.width = 44; img.height = 44;
    var brand = document.querySelector(".brand-logo");
    if (brand && brand.src) img.src = brand.src;
    var nm = document.createElement("span");
    nm.innerHTML = "THE <b>FUTURE SHIELD</b>";
    plate.appendChild(img); plate.appendChild(nm);
    world.appendChild(plate);
  }

  /* ---------- pan / zoom ---------- */
  var scale = 1, tx = 0, ty = 0, moved = false;
  function apply(){ world.style.transform = "translate("+tx+"px,"+ty+"px) scale("+scale+")"; }
  function fit(){
    var r = viewport.getBoundingClientRect();
    if (!r.width || !r.height) return;
    scale = Math.min(r.width / W, r.height / H);
    tx = (r.width - W * scale) / 2; ty = (r.height - H * scale) / 2;
    apply();
  }
  function zoomBy(f, cx, cy){
    var r = viewport.getBoundingClientRect();
    cx = (cx == null ? r.width/2 : cx); cy = (cy == null ? r.height/2 : cy);
    var ns = Math.max(0.35, Math.min(3.2, scale * f));
    tx = cx - (cx - tx) * (ns / scale); ty = cy - (cy - ty) * (ns / scale);
    scale = ns; apply();
  }
  var pointers = {}, pinchD = 0;
  viewport.addEventListener("pointerdown", function(ev){
    pointers[ev.pointerId] = {x:ev.clientX, y:ev.clientY};
    moved = false;
    try { viewport.setPointerCapture(ev.pointerId); } catch(e){}
  });
  viewport.addEventListener("pointermove", function(ev){
    var p = pointers[ev.pointerId]; if (!p) return;
    var ids = Object.keys(pointers);
    if (ids.length === 2){
      pointers[ev.pointerId] = {x:ev.clientX, y:ev.clientY};
      var a = pointers[ids[0]], b = pointers[ids[1]];
      var d = Math.hypot(a.x-b.x, a.y-b.y);
      if (pinchD) zoomBy(d/pinchD, (a.x+b.x)/2 - viewport.getBoundingClientRect().left, (a.y+b.y)/2 - viewport.getBoundingClientRect().top);
      pinchD = d; moved = true; return;
    }
    var dx = ev.clientX - p.x, dy = ev.clientY - p.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    if (moved){ tx += dx; ty += dy; apply(); }
    pointers[ev.pointerId] = {x:ev.clientX, y:ev.clientY};
  });
  function endPointer(ev){ delete pointers[ev.pointerId]; pinchD = 0; setTimeout(function(){ moved = false; }, 60); }
  viewport.addEventListener("pointerup", endPointer);
  viewport.addEventListener("pointercancel", endPointer);
  viewport.addEventListener("wheel", function(ev){
    ev.preventDefault();
    var r = viewport.getBoundingClientRect();
    zoomBy(ev.deltaY < 0 ? 1.12 : 0.89, ev.clientX - r.left, ev.clientY - r.top);
  }, {passive:false});
  window.addEventListener("resize", fit);

  /* side rail */
  function railBtn(id, fn){
    var el = document.getElementById(id);
    if (el) el.addEventListener("click", function(ev){ ev.stopPropagation(); fn(); });
  }
  railBtn("omapZoomIn", function(){ zoomBy(1.25); });
  railBtn("omapZoomOut", function(){ zoomBy(0.8); });
  railBtn("omapHome", fit);
  railBtn("omapFit", fit);
  railBtn("omapMe", function(){
    var me = seatsBox.querySelector(".office-seat.omap-me");
    if (!me) { fit(); return; }
    var r = viewport.getBoundingClientRect();
    scale = Math.max(scale, Math.min(1.6, r.width / 620));
    tx = r.width/2 - parseFloat(me.style.left || 600) * scale;
    ty = r.height/2 - parseFloat(me.style.top || 380) * scale;
    apply();
  });

  /* ---------- presence: halo + avatar/photo + name, speaking, arrival ---------- */
  var chosen = {};       /* name -> seat index (own click / broadcast) */
  var known = {};        /* name -> true (arrival glow) */
  var myName = "";
  function hash(s){ var h = 0; for (var i=0;i<s.length;i++) h = (h*31 + s.charCodeAt(i)) >>> 0; return h; }
  function seatEls(){ return Array.prototype.slice.call(seatsBox.querySelectorAll(".office-seat")); }
  function nameOf(el){ var n = el.querySelector(".seat-name"); return n ? n.textContent.trim() : ""; }

  function layout(){
    var els = seatEls();
    if (!els.length) return;
    myName = nameOf(els[0]);
    var names = els.map(nameOf);
    var order = names.slice().sort();
    var taken = {}, assign = {};
    order.forEach(function(nm){
      var idx = (chosen[nm] != null) ? chosen[nm] : (hash(nm) % SEATS.length);
      var guard = 0;
      while (taken[idx] && guard++ < SEATS.length) idx = (idx + 1) % SEATS.length;
      taken[idx] = true; assign[nm] = idx;
    });
    els.forEach(function(el, i){
      var nm = names[i], seat = SEATS[assign[nm]];
      el.classList.toggle("omap-me", i === 0);
      el.style.left = seat.x + "px"; el.style.top = seat.y + "px";
      el.dataset.zone = seat.z; el.dataset.seat = assign[nm];
      if (!known[nm]){
        known[nm] = true;
        el.classList.add("omap-arriving");
        setTimeout(function(){ el.classList.remove("omap-arriving"); }, 3200);
      }
      attachPhoto(el, i === 0, nm);
    });
    Object.keys(known).forEach(function(nm){ if (names.indexOf(nm) === -1) delete known[nm]; });
  }
  function attachPhoto(el, isMe, nm){
    var stream = null;
    if (isMe){
      var cv = document.getElementById("camVideo");
      if (cv && cv.srcObject) stream = cv.srcObject;
    } else {
      var tiles = document.querySelectorAll("#remoteTiles .tile");
      for (var i=0;i<tiles.length;i++){
        var tn = tiles[i].querySelector(".tname");
        if (tn && tn.textContent.indexOf(nm) !== -1){
          var v = tiles[i].querySelector("video");
          if (v && v.srcObject) stream = v.srcObject;
          el.classList.toggle("omap-speaking", tiles[i].classList.contains("speaking"));
          break;
        }
      }
    }
    if (isMe){
      var mine = document.getElementById("tileMyCam");
      el.classList.toggle("omap-speaking", !!(mine && mine.classList.contains("speaking")));
    }
    var vid = el.querySelector("video.omap-video");
    if (stream){
      if (!vid){
        vid = document.createElement("video");
        vid.className = "omap-video"; vid.autoplay = true; vid.playsInline = true; vid.muted = true;
        el.insertBefore(vid, el.firstChild);
      }
      if (vid.srcObject !== stream) vid.srcObject = stream;
      el.classList.add("omap-photo");
    } else if (vid){
      vid.srcObject = null; vid.remove(); el.classList.remove("omap-photo");
    }
  }
  function sitInZone(zone){
    if (!myName) layout();
    var used = {};
    seatEls().forEach(function(el){ if (!el.classList.contains("omap-me")) used[el.dataset.seat] = true; });
    for (var i=0;i<SEATS.length;i++){
      if (SEATS[i].z === zone && !used[i]){
        chosen[myName] = i; layout();
        if (window.FSMOfficeMove) window.FSMOfficeMove(i, zone);
        return;
      }
    }
  }
  window.addEventListener("fsm-office-move", function(ev){
    var d = ev.detail || {};
    if (d.name && typeof d.seat === "number" && SEATS[d.seat]){ chosen[d.name] = d.seat; layout(); }
  });

  var mo = new MutationObserver(function(){ layout(); });
  mo.observe(seatsBox, {childList:true});
  new MutationObserver(function(){
    document.querySelectorAll(".omap-label").forEach(function(l){ l.textContent = L(l.dataset.ar, l.dataset.en); });
    var hint = document.getElementById("omapHint");
    if (hint) hint.textContent = L("اضغط منطقة للجلوس فيها • اسحب لتحريك المكتب • +/− للتكبير",
                                     "Tap a zone to sit there • Drag to move the office • +/− to zoom");
  }).observe(document.documentElement, {attributes:true, attributeFilter:["lang"]});

  buildScene();
  layout();
  fit();
  setInterval(function(){ layout(); }, 900);
  setTimeout(fit, 350);
})();
