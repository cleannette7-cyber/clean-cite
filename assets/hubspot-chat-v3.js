/* Clean-Cité: HubSpot live chat, independent opt-in; Gemini unchanged. */
(function () {
  'use strict';
  const key = 'cc_hubspot_chat_consent_v1';
  let loaded = false;
  function read() { try { return localStorage.getItem(key); } catch (_) { return null; } }
  function save(v) { try { localStorage.setItem(key, v); } catch (_) {} }
  const style = document.createElement('style');
  style.textContent = `#cc-hs-control{position:fixed;left:12px;bottom:48px;z-index:100001;background:#0b2447;color:white;border:1px solid #fff;border-radius:22px;padding:10px 15px;font: bold 13px Arial,sans-serif;cursor:pointer;box-shadow:0 2px 9px #0003}#cc-hs-dialog{position:fixed;left:12px;bottom:105px;z-index:2147482001;width:min(340px,calc(100vw - 24px));box-sizing:border-box;background:white;color:#0b2447;padding:16px;border:1px solid #ced8e5;border-radius:14px;box-shadow:0 8px 30px #0003;font:14px/1.5 Arial,sans-serif}#cc-hs-dialog[hidden]{display:none}#cc-hs-dialog button{padding:9px;margin:4px;border:1px solid #0b2447;border-radius:8px;background:white;color:#0b2447;cursor:pointer}#cc-hs-dialog button[data-accept]{background:#0b2447;color:white}#hubspot-messages-iframe-container{left:0!important;right:auto!important;bottom:100px!important}body:has(.ccai-root.open) #hubspot-messages-iframe-container,body:has(.ccai-root.open) #cc-hs-control{visibility:hidden}#cc-hs-control.cc-hs-active{bottom:48px;left:12px;right:auto;position:fixed;color:white;background:#0b2447;border:1px solid #fff}`;
  document.head.appendChild(style);
  const control = document.createElement('button');
  control.id = 'cc-hs-control'; control.type = 'button'; control.textContent = 'Chat avec notre équipe';
  const panel = document.createElement('section'); panel.id = 'cc-hs-dialog'; panel.hidden = true;
  panel.setAttribute('role','dialog'); panel.setAttribute('aria-label','Préférences du chat HubSpot');
  panel.innerHTML = '<strong>Chat avec notre équipe</strong><p>Avec votre accord, HubSpot charge le chat et peut utiliser des cookies et traiter des données de navigation et les messages envoyés. Vous pouvez refuser et continuer à utiliser Gemini ou les autres moyens de contact. <a href="/confidentialite.html">Confidentialité</a>.</p><button type="button" data-accept>Accepter et ouvrir</button><button type="button" data-refuse>Refuser / retirer mon accord</button><button type="button" data-close>Fermer</button>';
  document.body.append(control,panel);
  function load(open) {
    if (loaded) { if(open) { const w=window.HubSpotConversations?.widget; if(w?.status?.().loaded) w.open(); else w?.load({widgetOpen:true}); } return; }
    loaded = true;
    window.hsConversationsSettings = Object.assign({}, window.hsConversationsSettings, {loadImmediately:false});
    if(open) { window.hsConversationsOnReady = window.hsConversationsOnReady || []; window.hsConversationsOnReady.push(function(){ window.HubSpotConversations?.widget?.load({widgetOpen:true}); }); }
    const script = document.createElement('script'); script.id = 'hs-script-loader'; script.async = true; script.defer = true; script.src = 'https://js-eu1.hs-scripts.com/150052923.js';
    script.onerror = function(){ loaded = false; script.remove(); control.classList.remove('cc-hs-active'); control.textContent = 'Chat équipe — réessayer'; };
    document.head.appendChild(script);
    control.classList.add('cc-hs-active'); control.textContent = 'Chat avec notre équipe';
  }
  control.onclick = function(){ if(read() === 'accepted') openChat(); else panel.hidden = !panel.hidden; };
  const status = document.createElement('p'); status.setAttribute('role','status'); panel.appendChild(status);
  function openChat(){
    panel.hidden = true;
    load(true);
    let attempts = 0; let requested = false;
    const timer = setInterval(function(){
      const widget = window.HubSpotConversations?.widget;
      if(widget && !requested){requested=true; try{widget.load({widgetOpen:true});}catch(_){} }
      if(widget && widget.status && widget.status().loaded){ clearInterval(timer); widget.open(); return; }
      if(++attempts >= 40){ clearInterval(timer); status.textContent = 'Le chat équipe est indisponible pour le moment. Appelez le 07 66 53 61 54 ou utilisez le formulaire de devis.'; panel.hidden = false; }
    }, 500);
  }
  panel.querySelector('[data-close]').onclick = function(){ panel.hidden = true; };
  panel.querySelector('[data-accept]').onclick = function(){ save('accepted'); status.textContent = ''; openChat(); };
  panel.querySelector('[data-refuse]').onclick = function(){ save('refused'); panel.hidden = true; if(loaded){ try { window.HubSpotConversations?.clear?.({resetWidget:true}); } catch (_) {} location.reload(); } };
  // Load only after an explicit click, including returning visitors.
})();
