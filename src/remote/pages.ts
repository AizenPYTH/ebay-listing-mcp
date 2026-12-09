/**
 * Pages HTML du service en ligne : consentement, messages, et pages publiques exigées par
 * l'annuaire des connecteurs (accueil, documentation, confidentialité, conditions, support).
 * Tout texte dynamique est échappé. Aucune ressource externe (pas de script, pas de police).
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
nav a{margin-right:14px}footer{margin-top:48px;font-size:.85rem;color:#6e6e73}code{background:#f5f5f7;padding:1px 5px;border-radius:4px}`

export function layout(settings: RemoteSettings, title: string, body: string): string {
  const name = escapeHtml(settings.serviceName)
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} – ${name}</title><style>${STYLE}</style></head>
<body><nav><a href="/">Accueil</a><a href="/documentation">Documentation</a><a href="/confidentialite">Confidentialité</a><a href="/conditions">Conditions</a><a href="/support">Support</a></nav>
${body}
<footer>${name} · édité par ${escapeHtml(settings.publisherName)} · service indépendant, non affilié à eBay Inc. ni à Anthropic.</footer>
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
  return settings.supportEmail
    ? `<a href="mailto:${escapeHtml(settings.supportEmail)}">${escapeHtml(settings.supportEmail)}</a>`
    : '(adresse de support à renseigner)'
}

export function homePage(settings: RemoteSettings): string {
  return layout(
    settings,
    'Accueil',
    `<h1>${escapeHtml(settings.serviceName)}</h1>
<p>Un connecteur pour Claude qui aide les vendeurs eBay à <strong>créer des annonces</strong> et à <strong>modifier leurs annonces en ligne</strong>
(titres, descriptions, prix, quantités, photos, caractéristiques), y compris par lots, avec aperçu, confirmation et annulation.</p>
<div class="card"><p><strong>Adresse du connecteur à ajouter dans Claude :</strong><br><code>${escapeHtml(settings.mcpUrl.href)}</code></p>
<p>Claude → Paramètres → Connecteurs → Ajouter un connecteur personnalisé, puis « Se connecter » et suivre la connexion eBay.</p></div>
<p>Gratuit. Le service n’utilise aucune IA de son côté : c’est Claude qui rédige, le service exécute après ta confirmation.</p>`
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
</ul>
<h2>Exemples de demandes</h2>
<ul>
<li>« Montre-moi mes annonces qui contiennent “iPhone 12” et leur prix. »</li>
<li>« Baisse de 10 % le prix de toutes mes coques iPhone 12, montre-moi l’aperçu avant. »</li>
<li>« Crée une annonce pour ce chargeur USB-C 20 W neuf avec ces photos (adresses https). »</li>
<li>« Annule la dernière modification de prix. »</li>
</ul>
<h2>Limites</h2>
<ul><li>500 annonces au maximum par demande ; les gros lots sont découpés et suivis avec etat_operation.</li>
<li>Annonces à variantes : lecture seule.</li>
<li>Photos : adresses https publiques uniquement.</li>
<li>Une publication qui entraînerait des frais d’insertion eBay est bloquée, sauf accord explicite.</li></ul>
<h2>Dépannage</h2>
<ul><li>« Reconnecte le connecteur » : Claude → Paramètres → Connecteurs → ce connecteur → Déconnecter puis Se connecter.</li>
<li>« Limite eBay atteinte » : le quota d’appels du jour est épuisé ; réessaie après la remise à zéro indiquée.</li></ul>
<p>Support : ${contact(settings)}</p>`
  )
}

export function privacyPage(settings: RemoteSettings): string {
  return layout(
    settings,
    'Politique de confidentialité',
    `<h1>Politique de confidentialité</h1>
<p><em>Brouillon à faire valider avant la mise en ligne publique.</em></p>
<h2>Responsable du traitement</h2><p>${escapeHtml(settings.publisherName)} — contact : ${contact(settings)}</p>
<h2>Données traitées</h2>
<ul>
<li><strong>Identité eBay</strong> : identifiant de compte et pseudo, pour rattacher l’accès au bon vendeur.</li>
<li><strong>Jetons d’accès eBay</strong> : conservés chiffrés (AES-256-GCM), jamais affichés ni transmis à Claude.</li>
<li><strong>Sauvegardes d’annonces</strong> : état des champs modifiés avant chaque modification, pour permettre l’annulation.</li>
<li><strong>Journal des opérations</strong> : résumé des créations et modifications (identifiants d’annonces, statut).</li>
</ul>
<p>Le service ne lit ni commandes, ni messages, ni paiements, ni données d’acheteurs. Il ne lit pas l’historique de tes conversations Claude.</p>
<h2>Finalité et base légale</h2><p>Exécuter les demandes que tu fais à Claude sur tes annonces (exécution du service que tu as demandé).</p>
<h2>Durées de conservation</h2>
<ul><li>Sauvegardes et journal des opérations : 30 jours.</li>
<li>Jetons eBay : jusqu’à la déconnexion, l’expiration ou la suppression de ton compte eBay.</li></ul>
<h2>Destinataires</h2><p>eBay (exécution des appels d’API) et l’hébergeur du service. Aucune vente ni partage de données à des fins publicitaires.</p>
<h2>Tes droits</h2><p>Accès, rectification, effacement : écris à ${contact(settings)}. La suppression de ton compte eBay entraîne l’effacement automatique de tes données.
Tu peux aussi saisir la CNIL.</p>`
  )
}

export function termsPage(settings: RemoteSettings): string {
  return layout(
    settings,
    'Conditions d’utilisation',
    `<h1>Conditions d’utilisation</h1>
<p><em>Brouillon à faire valider avant la mise en ligne publique.</em></p>
<ul>
<li>Service gratuit, fourni « en l’état », sans garantie de disponibilité.</li>
<li>Chaque écriture sur eBay n’a lieu qu’après ta confirmation explicite d’un aperçu : tu restes responsable du contenu de tes annonces
et du respect des règles d’eBay.</li>
<li>Des limites d’usage par vendeur protègent le quota d’appels partagé avec les autres utilisateurs.</li>
<li>Service indépendant, non affilié à eBay Inc. ni à Anthropic. « eBay » est une marque d’eBay Inc.</li>
</ul>
<p>Contact : ${contact(settings)}</p>`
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
