/* FS-OFFICE-ONE 2026-12-19 — ONE office only (Hasan correction):
   the same photorealistic company office photo fills the stage on the
   landing and inside the pre-share lobby. Participants sit INSIDE that
   photo at its real chairs/table with a soft light halo + photo/avatar +
   name/status; speaking light is stronger; a new arrival glows in.
   Click a chair spot to move there (broadcast via window.FSMOfficeMove,
   seat index 0-9, same relay as before). No map, no toggle, no nested box. */
(function(){
  "use strict";
  var seatsBox = document.getElementById("emptyAvatars");
  var realSeats = document.getElementById("realSeats");
  if (!seatsBox || !realSeats) return;
  function isEn(){ return document.documentElement.lang === "en"; }
  function L(ar, en){ return isEn() ? en : ar; }
  var POS = [
    {x:43,y:50},{x:61,y:50},{x:26,y:51},{x:77,y:51},
    {x:24,y:74},{x:42,y:76},{x:60,y:76},{x:78,y:74},
    {x:11,y:63},{x:90,y:63}
  ];
  var spots = [];
  POS.forEach(function(pos, i){
    var b = document.createElement("button");
    b.type = "button"; b.className = "real-spot"; b.dataset.pos = i;
    b.style.left = pos.x + "%"; b.style.top = pos.y + "%";
    b.title = L("اقعد هنا", "Sit here");
    b.setAttribute("aria-label", L("اقعد على هذا الكرسي", "Sit on this chair"));
    b.addEventListener("click", function(ev){ ev.stopPropagation(); sitAt(i); });
    realSeats.insertBefore(b, seatsBox);
    spots.push(b);
  });
  var chosen = {}, known = {}, myName = "";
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
      var idx = (chosen[nm] != null) ? (chosen[nm] % POS.length) : (hash(nm) % POS.length);
      var guard = 0;
      while (taken[idx] && guard++ < POS.length) idx = (idx + 1) % POS.length;
      taken[idx] = true; assign[nm] = idx;
    });
    els.forEach(function(el, i){
      var nm = names[i], pos = POS[assign[nm]];
      el.classList.toggle("omap-me", i === 0);
      el.style.left = pos.x + "%"; el.style.top = pos.y + "%";
      el.style.bottom = "auto"; el.style.right = "auto";
      el.dataset.seat = assign[nm];
      if (!known[nm]){
        known[nm] = true;
        el.classList.add("omap-arriving");
        setTimeout(function(){ el.classList.remove("omap-arriving"); }, 3200);
      }
      attachPhoto(el, i === 0, nm);
    });
    spots.forEach(function(b, i){ b.classList.toggle("is-taken", !!taken[i]); });
    Object.keys(known).forEach(function(nm){ if (names.indexOf(nm) === -1) delete known[nm]; });
  }
  function attachPhoto(el, isMe, nm){
    var stream = null;
    if (isMe){
      var cv = document.getElementById("camVideo");
      if (cv && cv.srcObject) stream = cv.srcObject;
      var mine = document.getElementById("tileMyCam");
      el.classList.toggle("omap-speaking", !!(mine && mine.classList.contains("speaking")));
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
  function sitAt(i){
    if (!myName) layout();
    if (!myName) return;
    chosen[myName] = i; layout();
    if (window.FSMOfficeMove) window.FSMOfficeMove(i, "table");
  }
  window.addEventListener("fsm-office-move", function(ev){
    var d = ev.detail || {};
    if (d.name && typeof d.seat === "number"){ chosen[d.name] = d.seat % POS.length; layout(); }
  });
  new MutationObserver(function(){ layout(); }).observe(seatsBox, {childList:true});
  new MutationObserver(function(){
    spots.forEach(function(b){
      b.title = L("اقعد هنا", "Sit here");
      b.setAttribute("aria-label", L("اقعد على هذا الكرسي", "Sit on this chair"));
    });
  }).observe(document.documentElement, {attributes:true, attributeFilter:["lang"]});
  layout();
  setInterval(layout, 900);
})();
