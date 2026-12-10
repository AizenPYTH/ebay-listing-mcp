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
${
  pending.perso
    ? `<p><strong>${client}</strong> demande à utiliser le connecteur privé <strong>${escapeHtml(settings.serviceName)} — messages et retours</strong> pour :</p>
<ul>
<li>lire tes conversations eBay avec les acheteurs et les annonces concernées ;</li>
<li>répondre à un acheteur — <strong>uniquement après ta confirmation</strong> du texte exact dans la conversation ;</li>
<li>lire tes demandes de retour et les commandes concernées (adresse de l’acheteur pour le bordereau) ;</li>
<li>acheter un bordereau de retour Boxtal avec tes réglages d’EBAY MANAGER — <strong>uniquement après ta confirmation</strong> d’un aperçu.</li>
</ul>
<p>Réservé au compte eBay du propriétaire du service. Aucun accès à tes paiements ou coordonnées bancaires. Tu pourras retirer l’accès à tout moment.</p>`
    : `<p><strong>${client}</strong> demande à utiliser <strong>${escapeHtml(settings.serviceName)}</strong> pour :</p>
<ul>
<li>lire tes annonces en ligne, tes catégories et tes politiques vendeur ;</li>
<li>créer des annonces et modifier tes annonces en ligne (titre, description, prix, quantité, photos, caractéristiques) —
<strong>uniquement après ta confirmation</strong> d’un aperçu dans la conversation.</li>
</ul>
<p>Aucun accès à tes commandes, messages, paiements ou coordonnées bancaires. Tu pourras retirer l’accès à tout moment.</p>`
}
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
<li><strong>envoyer_photos</strong>, <strong>photos_recues</strong> : envoi de photos en lot. Claude te donne un lien (depuis ton téléphone
ou ton ordinateur). Avec la liste de tes objets, la page affiche chaque objet avec son bouton « Ajouter des photos » : tu ranges toi-même
1 ou plusieurs photos par objet (la première est la photo principale) et tu peux retirer une photo mal placée. Sans liste, tu choisis
toutes tes photos d’un coup et Claude les répartit d’après l’ordre de prise de vue. Ouvert sur un ordinateur, le lien affiche un QR code :
scanne-le avec ton téléphone pour y ouvrir la même page, ou ajoute les photos depuis l’ordinateur. Claude reçoit ensuite les photos, objet par objet.</li>
</ul>
<h2>Exemples de demandes</h2>
<ul>
<li>« Montre-moi mes annonces qui contiennent “iPhone 12” et leur prix. »</li>
<li>« Baisse de 10 % le prix de toutes mes coques iPhone 12, montre-moi l’aperçu avant. »</li>
<li>« Crée une annonce pour ce chargeur USB-C 20 W neuf avec ces photos (adresses https). »</li>
<li>« J’ai 20 objets à mettre en vente : lampe, vase bleu, casque… Donne-moi un lien pour envoyer mes photos objet par objet,
puis prépare les annonces. »</li>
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
 * lu que par le script de la page et envoyé dans l'en-tête X-Lot. Avec une liste d'objets, une section
 * par objet (bouton d'ajout, photos rangées dans l'ordre, retrait possible) ; sinon, photos en vrac.
 * Chaque photo est réduite dans le navigateur (1600 px pour eBay, miniature 320 px), avec sa date de
 * prise de vue (EXIF si présente).
 */
export function photoUploadPage(settings: RemoteSettings, nonce: string): string {
  return layout(
    settings,
    'Envoyer des photos',
    `<h1>Envoyer tes photos</h1>
<div id="qr" class="card" style="display:none;text-align:center">
<p><strong>Tes photos sont sur ton téléphone ?</strong> Scanne ce code avec l’appareil photo du téléphone : cette page s’ouvre dessus.</p>
<img id="qrimg" alt="QR code du lien d’envoi" width="220" height="220">
<p style="font-size:.9rem;color:#6e6e73">Ou ajoute les photos depuis cet ordinateur, ci-dessous.</p>
</div>
<div class="card">
<p id="intro">Choisis <strong>toutes tes photos d’un coup</strong> (100 au maximum). Elles sont réduites sur ton appareil, puis déposées sur eBay.
Prends les photos objet par objet : Claude s’appuie sur l’ordre et l’heure de prise de vue pour les répartir.</p>
<p id="summary" style="display:none;font-weight:600"></p>
<p id="status" aria-live="polite">Chargement…</p>
<p id="error" role="alert" style="display:none;color:#b00020"></p>
</div>
<div id="free" style="display:none">
<p><label class="primary" id="pick" style="display:inline-block;padding:12px 20px;border-radius:8px;cursor:pointer">Choisir les photos
<input id="files" type="file" accept="image/*" multiple style="display:none"></label></p>
<div id="list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px"></div>
</div>
<div id="objets" style="display:none"></div>
<p id="done" class="card" style="display:none"><strong>C’est envoyé !</strong> Retourne dans Claude et dis « c’est envoyé ».</p>
<script nonce="${escapeHtml(nonce)}">${PHOTO_SCRIPT}</script>`
  )
}

const PHOTO_SCRIPT = `(function () {
  var secret = location.hash.slice(1);
  // Nouveau lien collé dans le même onglet : seul le fragment change, la page doit repartir de zéro.
  window.addEventListener('hashchange', function () { location.reload(); });
  var statusEl = document.getElementById('status');
  var errorEl = document.getElementById('error');
  var introEl = document.getElementById('intro');
  var summaryEl = document.getElementById('summary');
  var freeEl = document.getElementById('free');
  var sectionsEl = document.getElementById('objets');
  var doneEl = document.getElementById('done');
  var objets = [], groups = {}, items = [], queue = [], running = 0, nextRang = 0, maxPhotos = 100, stopped = false;
  function say(t) { statusEl.textContent = t; }
  function showError(t) { errorEl.textContent = t; errorEl.style.display = t ? 'block' : 'none'; }
  function fail(t) {
    say(t);
    freeEl.style.display = 'none';
    sectionsEl.style.display = 'none';
    summaryEl.style.display = 'none';
  }
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(secret)) {
    fail('Lien incomplet : rouvre le lien donné par Claude.');
    return;
  }
  function api(method, path, body) {
    var opts = { method: method, headers: { 'X-Lot': secret } };
    if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = body; }
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
    }, function () {
      return { ok: false, status: 0, data: { erreur: 'Pas de connexion : vérifie ton réseau puis réessaie.' } };
    });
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
  function makeGrid() {
    var grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;margin:12px 0';
    return grid;
  }
  function picker(label, onFiles) {
    var lab = document.createElement('label');
    lab.className = 'primary';
    lab.style.cssText = 'display:inline-block;padding:10px 16px;border-radius:8px;cursor:pointer';
    lab.textContent = label;
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.style.display = 'none';
    input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(input.files || []);
      input.value = '';
      if (files.length) onFiles(files);
    });
    lab.appendChild(input);
    return lab;
  }
  function section(numero, nom, canAdd) {
    var sec = document.createElement('section');
    sec.className = 'card';
    sec.style.margin = '16px 0';
    var head = document.createElement('div');
    head.style.cssText = 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap';
    var title = document.createElement('strong');
    title.textContent = numero ? numero + '. ' + nom : nom;
    var count = document.createElement('span');
    count.style.fontSize = '.9rem';
    head.appendChild(title);
    head.appendChild(count);
    sec.appendChild(head);
    var g = { objet: numero, nom: nom, grid: makeGrid(), count: count, ok: 0, pending: 0 };
    sec.appendChild(g.grid);
    if (canAdd) sec.appendChild(picker('Ajouter des photos', function (files) { addFiles(files, g); }));
    sectionsEl.appendChild(sec);
    groups[numero || 'x'] = g;
    return g;
  }
  function paint(it) {
    var text = { attente: 'en attente', envoi: 'envoi…', ok: it.principal && objets.length ? '✓ principale' : '✓', echec: it.error || 'échec' };
    it.badge.textContent = it.busy ? 'retrait…' : text[it.status];
    it.img.style.opacity = it.status === 'ok' && !it.busy ? '1' : '.45';
    it.del.style.display = it.status === 'envoi' || it.busy ? 'none' : 'block';
  }
  function tile(it, src) {
    var box = document.createElement('div');
    box.style.cssText = 'position:relative;aspect-ratio:1;border-radius:8px;overflow:hidden;background:#f5f5f7';
    var img = document.createElement('img');
    if (src) img.src = src;
    img.alt = '';
    img.style.cssText = 'width:100%;height:100%;object-fit:cover';
    var badge = document.createElement('span');
    badge.style.cssText = 'position:absolute;left:4px;bottom:4px;font-size:.75rem;background:#fff;border-radius:4px;padding:1px 4px';
    var del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Retirer cette photo';
    del.setAttribute('aria-label', 'Retirer cette photo');
    del.style.cssText = 'position:absolute;right:4px;top:4px;width:30px;height:30px;padding:0;border:none;border-radius:50%;background:rgba(0,0,0,.65);color:#fff;font-size:20px;line-height:30px';
    del.addEventListener('click', function () { removeItem(it); });
    box.appendChild(img);
    box.appendChild(badge);
    box.appendChild(del);
    it.box = box; it.img = img; it.badge = badge; it.del = del;
    it.group.grid.appendChild(box);
  }
  function forget(it) {
    items = items.filter(function (x) { return x !== it; });
    queue = queue.filter(function (x) { return x !== it; });
    if (it.box.parentNode) it.box.parentNode.removeChild(it.box);
    if (it.url) URL.revokeObjectURL(it.url);
    refresh();
  }
  function removeItem(it) {
    if (it.status === 'envoi' || it.busy) return;
    if (it.status !== 'ok') { forget(it); return; }
    it.busy = true;
    paint(it);
    api('DELETE', '/photos/envoi/' + encodeURIComponent(it.id)).then(function (r) {
      if (r.ok) { showError(''); forget(it); return; }
      it.busy = false;
      paint(it);
      showError((r.data && r.data.erreur) || 'Impossible de retirer cette photo : réessaie.');
    });
  }
  function refresh() {
    var c = { attente: 0, envoi: 0, ok: 0, echec: 0 };
    items.forEach(function (it) { c[it.status]++; });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      var mine = items.filter(function (it) { return it.group === g; });
      var first = mine.filter(function (it) { return it.status !== 'echec'; })[0];
      g.ok = 0; g.pending = 0;
      mine.forEach(function (it) {
        it.principal = it === first;
        if (it.status === 'ok') g.ok++;
        if (it.status === 'attente' || it.status === 'envoi') g.pending++;
        paint(it);
      });
      if (g.count) {
        g.count.textContent = g.ok ? g.ok + ' photo' + (g.ok > 1 ? 's' : '') + (g.pending ? ' · envoi en cours' : '') : g.pending ? 'envoi en cours' : 'aucune photo';
        g.count.style.color = g.ok ? '#1d7a3a' : g.pending ? '#6e6e73' : '#b45309';
      }
    });
    var pending = c.attente + c.envoi;
    say(items.length ? c.ok + ' photo(s) envoyée(s)' + (pending ? ' · ' + pending + ' en cours' : '') + (c.echec ? ' · ' + c.echec + ' échec(s) : retire-les ou réessaie' : '') : (objets.length ? 'Aucune photo pour l’instant.' : ''));
    if (objets.length) {
      var missing = [];
      for (var i = 1; i <= objets.length; i++) { var g = groups[i]; if (!g.ok && !g.pending) missing.push(i + '. ' + g.nom); }
      var withPhotos = objets.length - missing.length;
      summaryEl.textContent = withPhotos + ' objet(s) sur ' + objets.length + ' ont des photos.' +
        (missing.length ? ' Il manque : ' + missing.slice(0, 8).join(', ') + (missing.length > 8 ? ' et ' + (missing.length - 8) + ' autre(s)' : '') + '.' : ' Tous les objets ont au moins une photo.');
    }
    doneEl.style.display = !pending && c.ok > 0 ? 'block' : 'none';
  }
  function stop() {
    stopped = true;
    queue.forEach(function (q) { q.status = 'echec'; q.error = 'non envoyée'; });
    queue = [];
  }
  function one(it) {
    running++;
    it.status = 'envoi';
    paint(it);
    var mini = null;
    loadImage(it.url).then(function (img) {
      mini = toJpeg(img, 320, 0.6);
      var body = JSON.stringify({ image: toJpeg(img, 1600, 0.88), miniature: mini, nom: it.file.name, prisLe: it.prisLe, objet: it.objet, rang: it.rang });
      return api('POST', '/photos/envoi', body).then(function (r) {
        return !r.ok && r.status >= 500 ? api('POST', '/photos/envoi', body) : r;
      });
    }, function () {
      return { ok: false, status: -1, data: {} };
    }).then(function (r) {
      if (r.ok) {
        it.status = 'ok';
        it.id = r.data.id;
        if (mini) { it.img.src = 'data:image/jpeg;base64,' + mini; URL.revokeObjectURL(it.url); it.url = null; }
      } else {
        it.status = 'echec';
        it.error = r.status === -1 ? 'format non lu' : 'échec';
        if (r.data && r.data.erreur) showError(r.data.erreur);
        if (r.status === 410 || r.status === 401) stop();
      }
      running--;
      refresh();
      pump();
    });
  }
  function pump() {
    while (running < 2 && queue.length && !stopped) one(queue.shift());
  }
  function addFiles(files, g) {
    if (stopped) return;
    var room = maxPhotos - items.filter(function (it) { return it.status !== 'echec'; }).length;
    if (room <= 0) { showError(maxPhotos + ' photos maximum par lien : demande un nouveau lien à Claude.'); return; }
    showError(files.length > room ? 'Seulement ' + room + ' photo(s) ajoutée(s) : ' + maxPhotos + ' au maximum par lien.' : '');
    files = files.slice(0, room);
    doneEl.style.display = 'none';
    say('Préparation de ' + files.length + ' photo(s)…');
    Promise.all(files.map(function (f) {
      return exifDate(f).then(function (d) { return { file: f, prisLe: d || f.lastModified || null }; });
    })).then(function (list) {
      list.sort(function (a, b) { return (a.prisLe || 0) - (b.prisLe || 0); });
      list.forEach(function (x) {
        var it = { group: g, objet: g.objet, rang: nextRang++, status: 'attente', file: x.file, prisLe: x.prisLe, url: URL.createObjectURL(x.file) };
        items.push(it);
        tile(it, it.url);
        queue.push(it);
      });
      refresh();
      pump();
    });
  }
  api('GET', '/photos/lot').then(function (r) {
    if (!r.ok) { fail((r.data && r.data.erreur) || 'Lien indisponible : demande un nouveau lien à Claude.'); return; }
    var st = r.data;
    // Sur ordinateur : QR code pour ouvrir la même page sur le téléphone.
    if (window.matchMedia && window.matchMedia('(pointer: fine)').matches && window.innerWidth >= 700) {
      fetch('/photos/qr', { headers: { 'X-Lot': secret } }).then(function (q) { return q.ok ? q.text() : null; }).then(function (svg) {
        if (!svg) return;
        document.getElementById('qrimg').src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        document.getElementById('qr').style.display = 'block';
      }, function () {});
    }
    objets = st.objets || [];
    maxPhotos = st.maxPhotos || 100;
    if (objets.length) {
      introEl.textContent = 'Pour chaque objet, touche « Ajouter des photos » et choisis ses photos (1 ou plusieurs). ' +
        'La première photo d’un objet sera sa photo principale. Une photo au mauvais endroit ? Touche × pour la retirer.';
      objets.forEach(function (nom, i) { section(i + 1, nom, true); });
      summaryEl.style.display = 'block';
      sectionsEl.style.display = 'block';
    } else {
      groups.x = { objet: null, nom: '', grid: document.getElementById('list'), count: null, ok: 0, pending: 0 };
      document.getElementById('files').addEventListener('change', function () {
        var input = document.getElementById('files');
        var files = Array.prototype.slice.call(input.files || []);
        input.value = '';
        if (files.length) addFiles(files, groups.x);
      });
      freeEl.style.display = 'block';
    }
    var known = (st.photos || []).slice().sort(function (a, b) {
      return (a.rang === null ? Infinity : a.rang) - (b.rang === null ? Infinity : b.rang);
    });
    known.forEach(function (p) {
      var g = (p.objet && groups[p.objet]) || groups.x || section(null, 'Photos sans objet', false);
      var it = { group: g, objet: p.objet, rang: p.rang, status: 'ok', id: p.id };
      items.push(it);
      tile(it, p.miniature);
      if (typeof p.rang === 'number' && p.rang >= nextRang) nextRang = p.rang + 1;
    });
    refresh();
  });
})();`
