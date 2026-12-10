/**
 * Pages HTML du service en ligne : consentement, messages, et pages publiques exigées par
 * l'annuaire des connecteurs (accueil, documentation, confidentialité, conditions, mentions
 * légales, support). Tout texte dynamique est échappé. Aucune ressource externe (pas de script,
 * pas de police, pas de cookie).
 *
 * Les passages marqués « À COMPLÉTER » / « À VÉRIFIER » (encadrés jaunes) sont des informations
 * juridiques que l'éditeur doit fournir ou faire valider : ils ne doivent plus apparaître avant
 * l'ouverture publique (voir docs/vercel.md, « Points juridiques »).
 */
import type { PendingAuthorization } from './oauthProvider.js'
import type { RemoteSettings } from './settings.js'

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
}

const STYLE = `body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.55;color:#1d1d1f}
h1{font-size:1.6rem}h2{font-size:1.2rem;margin-top:2rem}a{color:#0654ba}
.card{border:1px solid #d2d2d7;border-radius:12px;padding:20px 24px;margin:24px 0}
.actions{display:flex;gap:12px;margin-top:20px}button{font-size:1rem;padding:10px 18px;border-radius:8px;border:1px solid #0654ba;cursor:pointer}
.primary{background:#0654ba;color:#fff}.secondary{background:#fff;color:#0654ba}
nav a{margin-right:14px}footer{margin-top:48px;font-size:.85rem;color:#6e6e73}code{background:#f5f5f7;padding:1px 5px;border-radius:4px}
.todo{background:#fff8d6;border:1px solid #e6c200;border-radius:6px;padding:2px 6px}`

/**
 * Hébergeur du service, recopié de la politique de confidentialité officielle de Vercel
 * (https://vercel.com/legal/privacy-notice, en vigueur le 1er juin 2026). À revérifier si Vercel déménage.
 */
const HOST_NAME_ADDRESS = 'Vercel Inc., 440 N Barranca Avenue #4133, Covina, CA 91723, États-Unis'

/** Information juridique manquante ou à faire valider : affichée en évidence, jamais inventée. */
function todo(text: string): string {
  return `<span class="todo">${escapeHtml(text)}</span>`
}

export function layout(settings: RemoteSettings, title: string, body: string): string {
  const name = escapeHtml(settings.serviceName)
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} – ${name}</title><style>${STYLE}</style></head>
<body><nav><a href="/">Accueil</a><a href="/documentation">Documentation</a><a href="/confidentialite">Confidentialité</a><a href="/conditions">Conditions</a><a href="/mentions-legales">Mentions légales</a><a href="/support">Support</a></nav>
${body}
<footer>${name} · édité par ${escapeHtml(settings.publisherName)} · <a href="mailto:${escapeHtml(settings.supportEmail)}">${escapeHtml(settings.supportEmail)}</a> · service indépendant, non affilié à eBay Inc. ni à Anthropic.</footer>
</body></html>`
}

export function consentPage(settings: RemoteSettings, pending: PendingAuthorization): string {
  const client = escapeHtml(pending.clientName)
  return layout(
    settings,
    'Autoriser l’accès',
    `<h1>Connecter ton compte eBay</h1>
<div class="card">
<p><strong>${client}</strong> demande à utiliser <strong>${escapeHtml(settings.serviceName)}</strong> pour :</p>
<ul>
<li>lire tes annonces en ligne, tes catégories et tes politiques vendeur ;</li>
<li>créer des annonces et modifier tes annonces en ligne (titre, description, prix, quantité, photos, caractéristiques) —
<strong>uniquement après ta confirmation</strong> d’un aperçu dans la conversation.</li>
</ul>
<p>Aucun accès à tes commandes, messages, paiements ou coordonnées bancaires. Tu pourras retirer l’accès à tout moment.</p>
<p>Étape suivante : connexion sur le site officiel d’eBay. Ton mot de passe eBay n’est jamais transmis à ce service.</p>
<form method="post" action="/consent">
<input type="hidden" name="pending" value="${escapeHtml(pending.id)}">
<input type="hidden" name="csrf" value="${escapeHtml(pending.csrf)}">
<div class="actions">
<button class="primary" type="submit" name="decision" value="allow">Continuer vers eBay</button>
<button class="secondary" type="submit" name="decision" value="deny">Refuser</button>
</div>
</form>
</div>
<p style="font-size:.9rem">Retour prévu vers : <code>${escapeHtml(new URL(pending.redirectUri).origin)}</code></p>`
  )
}

export function messagePage(settings: RemoteSettings, title: string, text: string): string {
  return layout(settings, title, `<h1>${escapeHtml(title)}</h1><div class="card"><p>${escapeHtml(text)}</p></div>`)
}

function contact(settings: RemoteSettings): string {
  return `<a href="mailto:${escapeHtml(settings.supportEmail)}">${escapeHtml(settings.supportEmail)}</a>`
}

export function homePage(settings: RemoteSettings): string {
  return layout(
    settings,
    'Accueil',
    `<h1>${escapeHtml(settings.serviceName)}</h1>
<p><strong>${escapeHtml(settings.serviceDescription)}.</strong></p>
<p>Un connecteur pour Claude qui aide les vendeurs eBay à <strong>créer des annonces</strong> et à <strong>modifier leurs annonces en ligne</strong>
(titres, descriptions, prix, quantités, photos, caractéristiques), y compris par lots, avec aperçu, confirmation et annulation.</p>
<div class="card"><p><strong>Adresse du connecteur à ajouter dans Claude :</strong><br><code>${escapeHtml(settings.mcpUrl.href)}</code></p>
<p>Claude → Paramètres → Connecteurs → Ajouter un connecteur personnalisé, puis « Se connecter » et suivre la connexion eBay.</p></div>
<p>Disponible pour les vendeurs de la place de marché eBay France (ebay.fr).</p>
<p>Le service n’utilise aucune IA de son côté : c’est Claude qui rédige, le service exécute après ta confirmation.</p>`
  )
}

export function documentationPage(settings: RemoteSettings): string {
  return layout(
    settings,
    'Documentation',
    `<h1>Documentation</h1>
<h2>Installation</h2>
<ol><li>Dans Claude : Paramètres → Connecteurs → Ajouter un connecteur personnalisé.</li>
<li>Adresse : <code>${escapeHtml(settings.mcpUrl.href)}</code></li>
<li>Clique sur « Se connecter », accepte sur la page du service, puis connecte-toi sur eBay.</li></ol>
<h2>Outils</h2>
<ul>
<li><strong>chercher_annonces</strong>, <strong>lire_annonce</strong> : lecture de tes annonces en ligne.</li>
<li><strong>suggerer_categorie</strong>, <strong>exigences_categorie</strong>, <strong>lister_politiques</strong> : préparation d’une annonce.</li>
<li><strong>quota_api</strong>, <strong>etat_operation</strong> : quotas eBay et suivi des opérations longues.</li>
<li><strong>creer_annonces</strong>, <strong>modifier_annonces</strong>, <strong>annuler_modification</strong> : écritures, toujours en deux temps
(aperçu puis confirmation explicite), avec sauvegarde et annulation possible.</li>
<li><strong>envoyer_photos</strong>, <strong>photos_recues</strong> : envoi de photos en lot. Claude te donne un lien ; tu y choisis toutes tes
photos d’un coup (depuis ton téléphone ou ton ordinateur) ; Claude voit ensuite leurs miniatures, numérotées dans l’ordre de prise de vue,
et les répartit entre tes annonces.</li>
</ul>
<h2>Exemples de demandes</h2>
<ul>
<li>« Montre-moi mes annonces qui contiennent “iPhone 12” et leur prix. »</li>
<li>« Baisse de 10 % le prix de toutes mes coques iPhone 12, montre-moi l’aperçu avant. »</li>
<li>« Crée une annonce pour ce chargeur USB-C 20 W neuf avec ces photos (adresses https). »</li>
<li>« J’ai 20 objets à mettre en vente : donne-moi un lien pour envoyer mes photos, puis prépare les annonces. »</li>
<li>« Annule la dernière modification de prix. »</li>
</ul>
<h2>Limites</h2>
<ul><li>${settings.maxListingsPerOperation} annonces au maximum par opération : pour plus, Claude découpe en plusieurs lots.</li>
<li>Une opération longue s’arrête proprement entre deux paquets avant la durée maximale du service ; les annonces non traitées
sont listées par etat_operation et n’ont pas été modifiées : il suffit de relancer pour elles (nouvel aperçu et confirmation).</li>
<li>${settings.userDailyCallLimit} appels eBay au maximum par compte et par jour (remise à zéro à minuit UTC).</li>
<li>Annonces à variantes : lecture seule.</li>
<li>Photos : adresses https publiques, ou envoi par le lien d’envoi (100 photos au maximum par lien, lien valable 3 heures,
miniatures effacées après 24 heures).</li>
<li>Une publication qui entraînerait des frais d’insertion eBay est bloquée, sauf accord explicite.</li></ul>
<h2>Dépannage</h2>
<ul><li>« Reconnecte le connecteur » : Claude → Paramètres → Connecteurs → ce connecteur → Déconnecter puis Se connecter.</li>
<li>« Limite eBay atteinte » ou « limite quotidienne du service » : réessaie après la remise à zéro indiquée.</li>
<li>« Durée maximale atteinte » : relance la même demande pour les annonces marquées « non_traitee ».</li></ul>
<p>Support : ${contact(settings)}</p>`
  )
}

export function privacyPage(settings: RemoteSettings): string {
  return layout(
    settings,
    'Politique de confidentialité',
    `<h1>Politique de confidentialité</h1>
<h2>Responsable du traitement</h2>
<p>${escapeHtml(settings.publisherName)}${
      settings.publisherAnonymous ? '' : ` — ${settings.publisherAddress ? escapeHtml(settings.publisherAddress) : todo('adresse postale à compléter')}`
    } — contact : ${contact(settings)}</p>
<h2>Données traitées</h2>
<ul>
<li><strong>Identité eBay</strong> : identifiant de compte et pseudo, pour rattacher l’accès au bon vendeur.</li>
<li><strong>Jetons d’accès eBay</strong> : conservés chiffrés (AES-256-GCM, clé distincte de la base de données), jamais affichés ni transmis à Claude.</li>
<li><strong>Jetons de connexion Claude</strong> : conservés uniquement sous forme d’empreinte (non réversible).</li>
<li><strong>Sauvegardes d’annonces</strong> : état des champs modifiés avant chaque modification, pour permettre l’annulation.</li>
<li><strong>Journal des opérations</strong> : résumé des créations et modifications (identifiants d’annonces, statut).</li>
<li><strong>Photos envoyées par un lien d’envoi</strong> : chaque photo est transmise directement à eBay (hébergement des photos d’annonces) et n’est
pas conservée par le service ; seuls son adresse eBay, son nom de fichier, sa date de prise de vue et une miniature (320 pixels) sont gardés,
pour que Claude puisse répartir les photos entre tes annonces.</li>
<li><strong>Compteurs d’usage</strong> : nombre d’appels eBay du jour, pour appliquer les limites d’usage.</li>
<li><strong>Données techniques</strong> : adresse IP et journal des requêtes (méthode, chemin, code de réponse, durée), traités par l’hébergeur pour la sécurité et le bon fonctionnement.</li>
</ul>
<p>Le service ne lit ni commandes, ni messages, ni paiements, ni données d’acheteurs. Il ne lit pas l’historique de tes conversations Claude.
Il ne dépose aucun cookie.</p>
<h2>Finalité et base légale</h2>
<ul><li>Exécuter les demandes que tu fais à Claude sur tes annonces eBay : exécution du service que tu as demandé (article 6.1.b du RGPD).</li>
<li>Sécurité, journaux techniques, limites d’usage et traitement des notifications de suppression de compte envoyées par eBay : intérêt légitime
à assurer la sécurité et le bon fonctionnement du service (article 6.1.f du RGPD).</li></ul>
<h2>Durées de conservation</h2>
<ul><li>Sauvegardes et journal des opérations : 30 jours.</li>
<li>Jetons de confirmation : 10 minutes ; codes de connexion : 5 minutes ; jetons d’accès Claude : 1 heure ; jetons de renouvellement Claude : 60 jours.</li>
<li>Compteurs d’usage : 2 jours.</li>
<li>Lots de photos envoyées par lien (adresses eBay, noms, dates et miniatures) : 24 heures ; le lien d’envoi expire après 3 heures.</li>
<li>Jetons eBay, profil et date de dernière utilisation : jusqu’à ta demande de suppression, la révocation de l’accès chez eBay,
la suppression de ton compte eBay, ou au plus tard <strong>12 mois sans utilisation</strong> du service (effacement automatique de toutes tes données).</li>
<li>Journaux d’exécution du service chez l’hébergeur (Vercel) : 1 jour. Vercel peut conserver ses propres journaux de sécurité selon sa politique de confidentialité.</li></ul>
<h2>Hébergement et destinataires</h2>
<p>Hébergement du service : Vercel (fonctions exécutées dans la région de Francfort). Base de données : Neon (PostgreSQL, région de Francfort).
Appels d’API : eBay. Aucune vente ni partage de données à des fins publicitaires.</p>
<p>Les données sont hébergées à Francfort (Allemagne). Vercel et Neon sont des sociétés américaines : un accès depuis les États-Unis
reste possible (assistance, maintenance). Ces transferts sont encadrés par leurs accords de traitement des données : certification au
Data Privacy Framework UE–États-Unis et clauses contractuelles types de la Commission européenne.</p>
<h2>Sécurité</h2>
<p>Connexions chiffrées (HTTPS), jetons eBay chiffrés, données séparées par vendeur, confirmation obligatoire avant toute écriture sur eBay.</p>
<h2>Tes droits</h2>
<p>Accès, rectification, effacement, limitation, opposition et portabilité : écris à ${contact(settings)}.
La suppression de ton compte eBay entraîne l’effacement automatique de tes données. Tu peux aussi adresser une réclamation à la CNIL (cnil.fr).</p>`
  )
}

export function termsPage(settings: RemoteSettings): string {
  return layout(
    settings,
    'Conditions d’utilisation',
    `<h1>Conditions d’utilisation</h1>
<ul>
<li>Service édité par ${escapeHtml(settings.publisherName)}, réservé aux vendeurs de la place de marché eBay France.</li>
<li>ListingFlow est gratuit.</li>
<li>Service fourni « en l’état », sans garantie de disponibilité.</li>
<li>Chaque écriture sur eBay n’a lieu qu’après ta confirmation explicite d’un aperçu : tu restes responsable du contenu de tes annonces
et du respect des règles d’eBay.</li>
<li>Des limites d’usage par vendeur protègent le quota d’appels partagé avec les autres utilisateurs.</li>
<li>Tu peux arrêter à tout moment : déconnecte le connecteur dans Claude et, si tu le souhaites, demande la suppression de tes données.</li>
<li>Service indépendant, non affilié à eBay Inc. ni à Anthropic. « eBay » est une marque d’eBay Inc.</li>
</ul>
<h2>Responsabilité</h2>
<ul>
<li>ListingFlow est fourni gratuitement, « en l’état ». L’éditeur fait de son mieux pour qu’il fonctionne correctement, sans garantir
l’absence d’erreurs ou d’interruptions.</li>
<li>Aucune modification n’est faite sur eBay sans ta confirmation d’un aperçu. Tu restes seul responsable du contenu et des prix de tes
annonces, et de leur conformité aux règles d’eBay.</li>
<li>Dans les limites permises par la loi, l’éditeur n’est pas responsable des dommages indirects liés à l’utilisation du service (par
exemple une perte de ventes ou de chiffre d’affaires). Cette limite ne s’applique pas en cas de faute lourde ou intentionnelle, ni quand
la loi interdit de limiter la responsabilité.</li>
<li>ListingFlow dépend de services extérieurs (eBay, Claude, Vercel, Neon). L’éditeur n’est pas responsable de leurs pannes ni de leurs
changements.</li>
</ul>
<h2>Droit applicable et litiges</h2>
<ul>
<li>Ces conditions sont soumises au droit français.</li>
<li>En cas de désaccord, écris d’abord à ${contact(settings)} pour chercher une solution amiable.</li>
<li>À défaut d’accord, le litige sera porté devant les tribunaux français compétents.</li>
</ul>
<p>Contact : ${contact(settings)}</p>`
  )
}

export function legalNoticePage(settings: RemoteSettings): string {
  const status = settings.publisherStatus ? escapeHtml(settings.publisherStatus) : todo('particulier ou entreprise (et numéro SIRET le cas échéant) à compléter')
  // Anonymat (éditeur personne physique non professionnel) : ni adresse ni téléphone, même s'ils sont renseignés.
  const identity = settings.publisherAnonymous
    ? ''
    : `<li>Adresse : ${settings.publisherAddress ? escapeHtml(settings.publisherAddress) : todo('adresse postale à compléter')}</li>
<li>Téléphone : ${settings.publisherPhone ? escapeHtml(settings.publisherPhone) : todo('numéro de téléphone à compléter')}</li>
`
  const anonymity = settings.publisherAnonymous
    ? `<p>Conformément à la loi n° 2004-575 du 21 juin 2004 pour la confiance dans l’économie numérique (LCEN), l’éditeur, personne physique
éditant ce service à titre non professionnel, ne publie ni son adresse ni son numéro de téléphone ; ses éléments d’identification ont été
communiqués à l’hébergeur.</p>
`
    : ''
  return layout(
    settings,
    'Mentions légales',
    `<h1>Mentions légales</h1>
<h2>Éditeur</h2>
<ul>
<li>Nom : ${escapeHtml(settings.publisherName)}</li>
<li>Statut : ${status}</li>
${identity}<li>Contact : ${contact(settings)}</li>
<li>Directeur de la publication : ${escapeHtml(settings.publisherName)}</li>
</ul>
${anonymity}<h2>Hébergeur</h2>
<p>${escapeHtml(HOST_NAME_ADDRESS)}.${settings.publisherAnonymous ? '' : ` ${todo('téléphone de l’hébergeur à recopier depuis la page légale officielle de Vercel')}`}</p>
<h2>Base de données</h2>
<p>Neon (PostgreSQL), région de Francfort (Allemagne).${
      settings.publisherAnonymous
        ? ' Voir la politique de confidentialité pour la liste des prestataires.'
        : ` ${todo('raison sociale et adresse à recopier depuis la page légale officielle de Neon')}`
    }</p>`
  )
}

export function supportPage(settings: RemoteSettings): string {
  return layout(
    settings,
    'Support',
    `<h1>Support</h1><div class="card"><p>Une question, un problème, une demande de suppression de données : ${contact(settings)}</p>
<p>Indique l’heure du problème et, si possible, l’identifiant d’opération (op-…). N’envoie jamais de mot de passe ni de code de connexion.</p></div>`
  )
}

/**
 * Page d'envoi de photos en lot. Le secret du lot est dans le fragment de l'adresse (#…) : il n'est
 * lu que par le script de la page et envoyé dans l'en-tête X-Lot. Chaque photo est réduite dans le
 * navigateur (1600 px pour eBay, miniature 320 px), avec sa date de prise de vue (EXIF si présente).
 */
export function photoUploadPage(settings: RemoteSettings, nonce: string): string {
  return layout(
    settings,
    'Envoyer des photos',
    `<h1>Envoyer tes photos</h1>
<div class="card">
<p>Choisis <strong>toutes tes photos d’un coup</strong> (100 au maximum). Elles sont réduites sur ton appareil, puis déposées sur eBay.
Prends les photos objet par objet : Claude s’appuie sur l’ordre et l’heure de prise de vue pour les répartir.</p>
<p><label class="primary" id="pick" style="display:inline-block;padding:12px 20px;border-radius:8px;cursor:pointer">Choisir les photos
<input id="files" type="file" accept="image/*" multiple style="display:none"></label></p>
<p id="status" aria-live="polite"></p>
</div>
<div id="list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px"></div>
<p id="done" class="card" style="display:none"><strong>C’est envoyé !</strong> Retourne dans Claude et dis « c’est envoyé ».</p>
<script nonce="${escapeHtml(nonce)}">${PHOTO_SCRIPT}</script>`
  )
}

const PHOTO_SCRIPT = `(function () {
  var secret = location.hash.slice(1);
  var input = document.getElementById('files');
  var statusEl = document.getElementById('status');
  var list = document.getElementById('list');
  var doneEl = document.getElementById('done');
  var sent = 0, failed = 0, total = 0, running = 0, queue = [];
  function say(t) { statusEl.textContent = t; }
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(secret)) {
    say('Lien incomplet : rouvre le lien donné par Claude.');
    document.getElementById('pick').style.display = 'none';
    return;
  }
  function exifDate(file) {
    return file.slice(0, 262144).arrayBuffer().then(function (ab) {
      try {
        var v = new DataView(ab);
        if (v.getUint16(0) !== 0xFFD8) return null;
        var off = 2;
        while (off + 4 < v.byteLength) {
          var marker = v.getUint16(off), len = v.getUint16(off + 2);
          if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {
            var t = off + 10, le = v.getUint16(t) === 0x4949;
            var u16 = function (p) { return v.getUint16(t + p, le); };
            var u32 = function (p) { return v.getUint32(t + p, le); };
            var find = function (start, tag) {
              var n = u16(start);
              for (var k = 0; k < n; k++) { var e = start + 2 + k * 12; if (u16(e) === tag) return e; }
              return -1;
            };
            var e = find(u32(4), 0x8769);
            if (e < 0) return null;
            var ifd = u32(e + 8);
            var d = find(ifd, 0x9003);
            if (d < 0) d = find(ifd, 0x9004);
            if (d < 0) return null;
            var p = u32(d + 8), s = '';
            for (var i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(t + p + i));
            var m = /^(\\d{4}):(\\d\\d):(\\d\\d) (\\d\\d):(\\d\\d):(\\d\\d)$/.exec(s);
            return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
          }
          if ((marker & 0xFF00) !== 0xFF00) return null;
          off += 2 + len;
        }
      } catch (err) { return null; }
      return null;
    }, function () { return null; });
  }
  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('format')); };
      img.src = url;
    });
  }
  function toJpeg(img, max, quality) {
    var w = img.naturalWidth, h = img.naturalHeight, scale = Math.min(1, max / Math.max(w, h));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', quality).split(',')[1];
  }
  function tile(url) {
    var box = document.createElement('div');
    box.style.cssText = 'position:relative;aspect-ratio:1;border-radius:8px;overflow:hidden;background:#f5f5f7';
    var img = document.createElement('img');
    img.src = url;
    img.alt = '';
    img.style.cssText = 'width:100%;height:100%;object-fit:cover;opacity:.45';
    var badge = document.createElement('span');
    badge.style.cssText = 'position:absolute;left:4px;bottom:4px;font-size:.75rem;background:#fff;border-radius:4px;padding:1px 4px';
    badge.textContent = 'en attente';
    box.appendChild(img); box.appendChild(badge); list.appendChild(box);
    return { img: img, badge: badge };
  }
  function progress() {
    say(sent + ' / ' + total + ' photo(s) envoyée(s)' + (failed ? ' · ' + failed + ' échec(s)' : ''));
    if (running === 0 && queue.length === 0 && sent + failed === total) {
      if (sent > 0) doneEl.style.display = 'block';
      say(sent + ' photo(s) envoyée(s) sur ' + total + (failed ? ' · ' + failed + ' échec(s) : réessaie ces photos.' : '.'));
    }
  }
  function send(body) {
    return fetch('/photos/envoi', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lot': secret }, body: body })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
      });
  }
  function one(item) {
    running++;
    item.view.badge.textContent = 'envoi…';
    return loadImage(item.url).then(function (img) {
      var body = JSON.stringify({ image: toJpeg(img, 1600, 0.88), miniature: toJpeg(img, 320, 0.6), nom: item.file.name, prisLe: item.prisLe });
      return send(body).then(function (r) {
        if (!r.ok && r.status >= 500) return send(body);
        return r;
      });
    }).then(function (r) {
      if (r.ok) { sent++; item.view.badge.textContent = '✓'; item.view.img.style.opacity = '1'; }
      else {
        failed++;
        item.view.badge.textContent = 'échec';
        if (r.data && r.data.erreur) say(r.data.erreur);
        if (r.status === 410) { failed += queue.length; queue.forEach(function (q) { q.view.badge.textContent = 'non envoyée'; }); queue.length = 0; }
      }
    }, function () {
      failed++;
      item.view.badge.textContent = 'format non lu';
    }).then(function () {
      running--;
      URL.revokeObjectURL(item.url);
      progress();
      next();
    });
  }
  function next() {
    while (running < 2 && queue.length) one(queue.shift());
  }
  input.addEventListener('change', function () {
    var files = Array.prototype.slice.call(input.files || []);
    input.value = '';
    if (!files.length) return;
    doneEl.style.display = 'none';
    say('Préparation de ' + files.length + ' photo(s)…');
    Promise.all(files.map(function (f) {
      return exifDate(f).then(function (d) { return { file: f, prisLe: d || f.lastModified || null }; });
    })).then(function (items) {
      items.sort(function (a, b) { return (a.prisLe || 0) - (b.prisLe || 0); });
      items.forEach(function (it) { it.url = URL.createObjectURL(it.file); it.view = tile(it.url); queue.push(it); });
      total += items.length;
      progress();
      next();
    });
  });
})();`
