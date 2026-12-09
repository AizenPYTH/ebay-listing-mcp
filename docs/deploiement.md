# Mettre le connecteur en ligne — guide pas à pas

À suivre **après** avoir pris les décisions de `docs/connecteur-distant.md` (section 5).
Rien ici ne doit être fait sans ton accord ; chaque étape dit qui la fait.

Dans ce guide, `https://TON-DOMAINE` désigne l'adresse publique choisie (ex. `https://annonces.exemple.fr`).

---

## Étape 1 — Préparer deux secrets (toi, 2 minutes)

Dans un terminal (PowerShell sur ton PC suffit) :

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

→ c'est **EBAY_MCP_TOKEN_KEY** (clé de chiffrement des jetons eBay des vendeurs).

```bash
node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"
```

→ c'est **EBAY_VERIFICATION_TOKEN** (vérification des notifications eBay).

Range-les dans un gestionnaire de mots de passe. **Ne les colle jamais dans une conversation,
un e-mail ou Git.** Si EBAY_MCP_TOKEN_KEY est perdue, tous les vendeurs devront simplement se
reconnecter ; si elle fuit, il faut la changer et faire reconnecter tout le monde.

## Étape 2 — Héberger le service (toi, guidé)

Le service a besoin d'un conteneur **toujours allumé**, d'un **disque persistant** monté sur
`/data`, et d'une adresse **https**. Le dépôt contient un `Dockerfile` prêt à l'emploi.

### Option A — Hébergeur géré (≈ 5 $/mois, zéro entretien : Railway, Fly.io…)

1. Créer un compte, « nouveau service depuis un dépôt GitHub » → `AizenPYTH/ebay-listing-mcp`,
   branche `connecteur-distant` (le `Dockerfile` est détecté automatiquement).
2. Ajouter un **volume** (1 Go suffit) monté sur **`/data`**.
3. Variables (en « secrets » quand l'hébergeur le propose) — voir la liste à l'étape 4.
4. Associer ton domaine (ou utiliser l'adresse fournie par l'hébergeur), puis mettre cette adresse
   dans `PUBLIC_URL`.
5. Une seule instance (pas de mise à l'échelle automatique) : les connexions en cours sont gardées
   en mémoire.

### Option B — Serveur gratuit à toi (Oracle Cloud « Always Free », région Paris ou Marseille)

1. Créer une machine Ubuntu (forme « Always Free »), ouvrir les ports **80** et **443**.
2. Faire pointer ton domaine (enregistrement DNS A) vers l'adresse IP de la machine.
3. Sur la machine : installer Docker, cloner le dépôt, puis dans le dossier `deploy/` créer un
   fichier `.env` (jamais commité) avec `DOMAIN=TON-DOMAINE` et les variables de l'étape 4.
4. Lancer : `docker compose up -d --build` (dans `deploy/`). Caddy obtient le certificat https
   tout seul.
5. Activer les mises à jour de sécurité automatiques d'Ubuntu (`unattended-upgrades`).
6. Sauvegarder régulièrement le volume `data` (il contient des jetons **chiffrés**).

## Étape 3 — Nouvelle application eBay dédiée (toi, sur developer.ebay.com)

1. **Application Keys** → créer un nouveau jeu de clés **Production** (nom du connecteur).
   Garder le Client ID et le Client Secret pour l'étape 4 (Client Secret = secret).
2. **User Tokens** → « Get a Token from eBay via Your Application » → **Add eBay Redirect URL** :
   - *Display Title* : le nom du connecteur ;
   - *Privacy Policy URL* : `https://TON-DOMAINE/confidentialite` ;
   - *Auth Accepted URL* : `https://TON-DOMAINE/ebay/callback` ;
   - *Auth Declined URL* : `https://TON-DOMAINE/ebay/callback` ;
   - type **OAuth**. Noter le **RuName** créé → `EBAY_RU_NAME`.
3. **Alerts & Notifications** → *Marketplace Account Deletion* (le service doit déjà tourner) :
   - e-mail de contact ;
   - *Notification Endpoint* : `https://TON-DOMAINE/ebay/account-deletion` ;
   - *Verification token* : la valeur de `EBAY_VERIFICATION_TOKEN` ;
   - Enregistrer : eBay envoie un défi, le service répond seul. Puis « Send Test Notification ».
4. Plus tard, quand il y aura des utilisateurs : **Application Growth Check** (gratuit) pour
   relever les quotas.

## Étape 4 — Variables du service (dans l'hébergeur)

| Variable | Valeur | Secret ? |
|---|---|---|
| `PUBLIC_URL` | `https://TON-DOMAINE` | non |
| `EBAY_CLIENT_ID` | Client ID de la nouvelle application | non |
| `EBAY_CLIENT_SECRET` | Client Secret de la nouvelle application | **oui** |
| `EBAY_RU_NAME` | RuName de l'étape 3 | non |
| `EBAY_ENVIRONMENT` | `production` (ou `sandbox` pour un service de test) | non |
| `EBAY_MCP_TOKEN_KEY` | étape 1 | **oui** |
| `EBAY_VERIFICATION_TOKEN` | étape 1 | **oui** |
| `SERVICE_NAME` | nom affiché | non |
| `PUBLISHER_NAME` | toi ou ta société | non |
| `SUPPORT_EMAIL` | adresse de support | non |
| `USER_DAILY_CALL_LIMIT` | `1500` (par vendeur et par jour) | non |

Ne **pas** mettre de politiques par défaut (`EBAY_FULFILLMENT_POLICY_ID`…) : en ligne, elles sont
ignorées volontairement (elles appartiennent à un seul vendeur).

## Étape 5 — Vérifications (toi, 2 minutes)

- `https://TON-DOMAINE/healthz` affiche `{"status":"ok"}` ;
- `https://TON-DOMAINE/` affiche la page d'accueil avec l'adresse `https://TON-DOMAINE/mcp` ;
- `https://TON-DOMAINE/.well-known/oauth-protected-resource/mcp` affiche la configuration OAuth.

## Étape 6 — Tester dans Claude (toi)

1. Claude (web) → **Paramètres → Connecteurs → Ajouter un connecteur personnalisé** →
   adresse `https://TON-DOMAINE/mcp`.
2. **Se connecter** → page « Connecter ton compte eBay » du service → **Continuer vers eBay** →
   connexion eBay → retour automatique dans Claude.
3. Tester d'abord en **lecture** (« cherche mes annonces iPhone »), puis une petite modification
   avec aperçu, puis l'annulation.
4. Idéalement, faire d'abord tout ce parcours avec un service **sandbox** (compte de test eBay)
   : c'est aussi ce compte de test qui sera donné aux vérificateurs d'Anthropic.

## Étape 7 — Soumission à l'annuaire (toi, guidé)

Portail : `claude.ai/directory/manage` → *Submit new* → *MCP connector*. Préparer :

- adresse `https://TON-DOMAINE/mcp`, authentification **OAuth (DCR)** ;
- nom (≤ 100 caractères), phrase d'accroche (≤ 200), description (≤ 2 000), 1 à 5 catégories ;
- documentation `https://TON-DOMAINE/documentation`, confidentialité `https://TON-DOMAINE/confidentialite`,
  support, icône, site web, éditeur ;
- au moins **3 exemples de demandes** (voir la page Documentation) ;
- un **compte de test avec données** (compte sandbox eBay) pour les vérificateurs ;
- confirmation que **chaque outil** a été testé dans Claude.

Après publication : signaler à Anthropic tout changement important (outils, données, adresse).
