# Mettre le connecteur en ligne — variante serveur permanent, et soumission à l'annuaire

> **Le chemin principal est Vercel + Neon : voir [`vercel.md`](vercel.md).** Ce document décrit
> seulement (1) la variante « serveur permanent » avec Docker, si un jour tu quittes Vercel, et
> (2) la soumission à l'annuaire des connecteurs Claude.

Dans ce document, `https://TON-DOMAINE` désigne l'adresse publique du service.

---

## 1. Variante serveur permanent (Docker)

Même code, même base PostgreSQL, mêmes variables que sur Vercel (tableau complet :
[`vercel.md`](vercel.md), section 7). Aucun jeton n'est écrit sur le disque du serveur : tout est
dans la base (Neon, région Francfort). Différences :

- commande : `node dist/cli.js serve-http` (c'est ce que lance l'image `Dockerfile`) ;
- `CRON_SECRET` reste utile mais le nettoyage tourne aussi tout seul toutes les 6 heures ;
- `PUBLIC_URL` est **obligatoire** (pas d'adresse fournie automatiquement) ;
- les opérations gardent un budget de temps (`OPERATION_TIME_BUDGET_SECONDS`, 240 s par défaut).

### Option A — Hébergeur de conteneurs géré (Railway, Fly.io…)

1. « Nouveau service depuis un dépôt GitHub » → `AizenPYTH/ebay-listing-mcp`, branche
   `connecteur-distant` (le `Dockerfile` est détecté).
2. Variables (en « secrets » quand l'hébergeur le propose) : voir [`vercel.md`](vercel.md),
   section 7, avec `PUBLIC_URL=https://TON-DOMAINE`.
3. Aucun disque à ajouter. Plusieurs instances possibles (l'état est partagé par la base).

### Option B — Serveur à toi (ex. Oracle Cloud « Always Free », région Paris ou Marseille)

1. Machine Ubuntu, ports **80** et **443** ouverts, domaine pointé vers son adresse IP.
2. Installer Docker, cloner le dépôt, et dans `deploy/` créer un fichier `.env` (jamais commité)
   avec `DOMAIN=TON-DOMAINE` et les variables de [`vercel.md`](vercel.md), section 7.
3. Dans `deploy/` : `docker compose up -d --build`. Caddy obtient le certificat https tout seul.
4. Activer les mises à jour de sécurité automatiques d'Ubuntu (`unattended-upgrades`).

### Vérifications

`https://TON-DOMAINE/healthz` → `{"status":"ok"}` ; `https://TON-DOMAINE/healthz/complet` →
`{"status":"ok","base":"ok"}` ; `https://TON-DOMAINE/` → page d'accueil ListingFlow.

## 2. Soumission à l'annuaire des connecteurs Claude (plus tard)

À faire **après** : tests sandbox concluants, production en Vercel Pro, points juridiques réglés
([`vercel.md`](vercel.md), section 8).

Portail : `claude.ai/directory/manage` → *Submit new* → *MCP connector*. Préparer :

- adresse `https://listingflow.vercel.app/mcp` (ou ton domaine), authentification **OAuth (DCR)** ;
- nom **ListingFlow**, phrase d'accroche (≤ 200 caractères), description (≤ 2 000), 1 à 5 catégories ;
- liens : documentation `/documentation`, confidentialité `/confidentialite`, support `/support`,
  icône, site web, éditeur (Farouq Dib) ;
- au moins **3 exemples de demandes** (voir la page Documentation) ;
- un **compte de test avec données** : l'utilisateur **sandbox** eBay, connecté à un service de
  test, pour les vérificateurs ;
- confirmation que **chaque outil** a été testé dans Claude.

Après publication : signaler à Anthropic tout changement important (outils, données, adresse).
