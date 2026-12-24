/* Clean-Cité: HubSpot live chat, independent opt-in; Gemini unchanged. */
(function () {
  'use strict';
  const key = 'cc_hubspot_chat_consent_v1';
  let loaded = false;
  function read() { try { return localStorage.getItem(key); } catch (_) { return null; } }
  function save(v) { try { localStorage.setItem(key, v); } catch (_) {} }
  const style = document.createElement('style');
  style.textContent = `#cc-hs-control{position:fixed;left:12px;bottom:48px;z-index:99998;background:#0b2447;color:white;border:1px solid #fff;border-radius:22px;padding:10px 15px;font: bold 13px Arial,sans-serif;cursor:pointer;box-shadow:0 2px 9px #0003}#cc-hs-dialog{position:fixed;left:12px;bottom:100px;z-index:2147482001;width:min(340px,calc(100vw - 24px));box-sizing:border-box;background:white;color:#0b2447;padding:16px;border:1px solid #ced8e5;border-radius:14px;box-shadow:0 8px 30px #0003;font:14px/1.5 Arial,sans-serif}#cc-hs-dialog[hidden]{display:none}#cc-hs-dialog button{padding:9px;margin:4px;border:1px solid #0b2447;border-radius:8px;background:white;color:#0b2447;cursor:pointer}#cc-hs-dialog button[data-accept]{background:#0b2447;color:white}#hubspot-messages-iframe-container{left:0!important;right:auto!important;bottom:48px!important}body:has(.ccai-root.open) #hubspot-messages-iframe-container,body:has(.ccai-root.open) #cc-hs-control{visibility:hidden}#cc-hs-control.cc-hs-active{bottom:12px;left:auto;right: auto;position:static;margin:8px 12px;color:#0b2447;background:white;box-shadow:none;border:1px solid #ced8e5}`;
  document.head.appendChild(style);
  const control = document.createElement('button');
  control.id = 'cc-hs-control'; control.type = 'button'; control.textContent = 'Chat avec notre équipe';
  const panel = document.createElement('section'); panel.id = 'cc-hs-dialog'; panel.hidden = true;
  panel.setAttribute('role','dialog'); panel.setAttribute('aria-label','Préférences du chat HubSpot');
  panel.innerHTML = '<strong>Chat avec notre équipe</strong><p>Avec votre accord, HubSpot charge le chat et peut utiliser des cookies et traiter des données de navigation et les messages envoyés. Vous pouvez refuser et continuer à utiliser Gemini ou les autres moyens de contact. <a href="/confidentialite.html">Confidentialité</a>.</p><button type="button" data-accept>Accepter et ouvrir</button><button type="button" data-refuse>Refuser / retirer mon accord</button><button type="button" data-close>Fermer</button>';
  document.body.append(control,panel);
  function load(open) {
    if (loaded) { if(open) window.HubSpotConversations?.widget?.open(); return; }
    loaded = true;
    window.hsConversationsSettings = Object.assign({}, window.hsConversationsSettings, {loadImmediately:true});
    if(open) { window.hsConversationsOnReady = window.hsConversationsOnReady || []; window.hsConversationsOnReady.push(function(){ window.HubSpotConversations?.widget?.open(); }); }
    const script = document.createElement('script'); script.id = 'hs-script-loader'; script.async = true; script.defer = true; script.src = 'https://js-eu1.hs-scripts.com/150052923.js';
    script.onerror = function(){ loaded = false; script.remove(); control.classList.remove('cc-hs-active'); control.textContent = 'Chat équipe — réessayer'; };
    document.head.appendChild(script);
    control.classList.add('cc-hs-active'); control.textContent = 'Préférences du chat HubSpot';
  }
  control.onclick = function(){ panel.hidden = !panel.hidden; };
  panel.querySelector('[data-close]').onclick = function(){ panel.hidden = true; };
  panel.querySelector('[data-accept]').onclick = function(){ save('accepted'); panel.hidden = true; load(true); };
  panel.querySelector('[data-refuse]').onclick = function(){ save('refused'); panel.hidden = true; if(loaded){ try { window.HubSpotConversations?.clear?.({resetWidget:true}); } catch (_) {} location.reload(); } };
  if(read() === 'accepted') load(false);
})();
