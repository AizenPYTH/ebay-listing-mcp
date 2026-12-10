# ListingFlow sur Vercel — guide pas à pas

Ce guide explique, sans connaissances techniques, comment mettre en ligne **ListingFlow**
(« Assistant de gestion d'annonces pour vendeurs eBay ») sur **Vercel**, avec une base de
données **Neon** à Francfort, d'abord en **test sandbox**, puis en production.

> Règle d'or : les **secrets** (mots de passe, clés, jetons) se collent **uniquement** dans les
> écrans de Vercel, Neon ou eBay prévus pour ça. Jamais dans une conversation, un e-mail, un
> fichier du dépôt ou une capture d'écran partagée.

---

## 0. Où en est le projet

| Élément | État |
|---|---|
| Code du connecteur en ligne (OAuth pour Claude, connexion eBay par vendeur, 10 outils) | ✅ prêt |
| Stockage PostgreSQL (Neon) avec migrations automatiques | ✅ prêt |
| Jetons eBay chiffrés (AES-256-GCM) avant d'entrer dans la base | ✅ prêt |
| Opérations longues adaptées à Vercel (lots limités, arrêt propre, reprise) | ✅ prêt |
| Plafonds : 1 000 appels eBay / vendeur / jour, 4 500 appels Trading / jour au total | ✅ prêt |
| Point d'entrée Vercel (`api/index.js`), configuration (`vercel.json`), nettoyage quotidien | ✅ prêt |
| Pages publiques ListingFlow (accueil, documentation, confidentialité, conditions, mentions légales, support) | ✅ prêtes, **avec des mentions juridiques à compléter** (section 8) |
| Tests automatiques (faux eBay, base PostgreSQL en mémoire) | ✅ 100 % réussis |
| Production en ligne : projet Vercel `listingflow` → **https://listingflow-lilac.vercel.app** (`listingflow.vercel.app` était déjà pris), base Neon Francfort | ✅ déployée le 9 décembre 2026 |
| Application eBay : jeu de clés existant **« SELL »** (partagé avec tes autres outils), RuName dédié « ListingFlow » | ✅ réglée. Plafond Trading de ListingFlow abaissé à **2 500 / jour** (`GLOBAL_TRADING_DAILY_LIMIT`) car le quota est partagé |
| Vérifications de la section 4.4 (dont le routage Vercel) | ✅ toutes réussies |
| Notifications eBay de suppression de compte : le jeu « SELL » est en **exemption** | ⏳ à décider avant l'ouverture à d'autres vendeurs (section 5, étape 6) |
| Test sandbox | ⏳ reporté (« on verra plus tard ») |
| Validation juridique, soumission à l'annuaire Claude | ⏳ plus tard |

## 1. Comment ça marche (en une image)

```
 Claude (web)  ──OAuth──▶  ListingFlow sur Vercel (Francfort)  ──▶  API eBay (compte du vendeur)
                                   │
                                   ▼
                         Base Neon PostgreSQL (Francfort)
             jetons eBay chiffrés · opérations · sauvegardes · compteurs
```

- Chaque vendeur se connecte **avec son propre compte eBay**. Ton compte n'est jamais utilisé
  pour les autres.
- Vercel ne garde rien sur ses disques : tout l'état est dans la base Neon.
- Le service n'appelle **aucune IA** : Claude rédige, ListingFlow exécute après confirmation.

## 2. Ce dont tu auras besoin

| Compte | Pour quoi | Qui le crée |
|---|---|---|
| GitHub | le dépôt `AizenPYTH/ebay-listing-mcp` (existe déjà) | — |
| Vercel | héberger le service | toi |
| Neon | la base de données (région **Francfort**) | toi (directement ou via Vercel) |
| eBay Developers | une **nouvelle application dédiée** à ListingFlow | toi |

Deux environnements séparés, comme décidé :

| | Test (sandbox) | Production |
|---|---|---|
| Projet Vercel | `listingflow-sandbox` *(nom à choisir)* | `listingflow` → `listingflow.vercel.app` |
| Base Neon | base **séparée** de test | base de production |
| Clés eBay | jeu de clés **Sandbox** | jeu de clés **Production** |
| `EBAY_ENVIRONMENT` | `sandbox` | `production` |
| Offre Vercel | Hobby (essais privés) | **Pro avant l'ouverture publique** |

## 3. Préparer les secrets (sur ton ordinateur, 2 minutes)

Dans un terminal (PowerShell suffit), lance ces trois commandes **une par une**. Chacune affiche
une longue valeur aléatoire : copie-la directement dans Vercel (section 4.3), ou range-la dans un
gestionnaire de mots de passe. Fais-le **séparément pour le test et pour la production**
(valeurs différentes).

Clé de chiffrement des jetons eBay → `EBAY_MCP_TOKEN_KEY` :

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Secret de la tâche de nettoyage → `CRON_SECRET` :

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Jeton de vérification eBay (suppression de compte) → `EBAY_VERIFICATION_TOKEN` :

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

⚠️ Si `EBAY_MCP_TOKEN_KEY` est perdue ou changée, les vendeurs devront simplement reconnecter
leur compte eBay. Si elle fuit : la changer, puis faire reconnecter tout le monde.

## 4. Mettre en ligne le service de TEST (sandbox)

### 4.1 Base de données Neon (test)

1. Sur Neon : créer un projet, **région AWS Europe Central 1 (Frankfurt)**.
   *(Autre possibilité : depuis Vercel → Storage → Neon, qui crée la base et la variable pour toi.
   Choisis aussi Francfort.)*
2. Copier la **chaîne de connexion** (elle commence par `postgresql://`). C'est un **secret** :
   elle contient le mot de passe de la base. Elle ira dans `DATABASE_URL`.
3. Rien d'autre à faire : les tables sont créées **automatiquement** au premier démarrage.

### 4.2 Clés eBay de test (sandbox)

Sur developer.ebay.com, dans la **nouvelle application dédiée** à ListingFlow :

1. **Application Keys** → jeu de clés **Sandbox** : noter l'**App ID (Client ID)** et le
   **Cert ID (Client Secret)** (secret).
2. **User Tokens** → *Get a Token from eBay via Your Application* → **Add eBay Redirect URL** :
   - *Display Title* : `ListingFlow` ;
   - *Privacy Policy URL* : `https://ADRESSE-DE-TEST/confidentialite` ;
   - *Auth Accepted URL* et *Auth Declined URL* : `https://ADRESSE-DE-TEST/ebay/callback` ;
   - type **OAuth** → noter le **RuName** créé.
   *(ADRESSE-DE-TEST = l'adresse donnée par Vercel au projet de test, ex.
   `listingflow-sandbox.vercel.app` ; tu peux créer le projet Vercel d'abord pour la connaître.)*
3. Créer un **utilisateur de test sandbox** (*Sandbox user*) : c'est avec lui que tu te
   connecteras pendant les essais (aucun vrai compte, aucune vraie annonce).

### 4.3 Projet Vercel (test)

1. Vercel → **Add New → Project** → importer `AizenPYTH/ebay-listing-mcp`.
2. **Framework Preset : Other.** Ne rien changer d'autre : `vercel.json` fournit les commandes
   (`npm ci`, `npm run build`), la région **Francfort (fra1)**, la durée maximale (300 s), la
   redirection de toutes les adresses vers le service et la tâche de nettoyage quotidienne.
3. Settings → **Git** (ou **Environments → Production**) → branche de production :
   **`connecteur-distant`** (la branche `main` reste la version locale pour Claude Desktop).
   Le tout premier déploiement, fait automatiquement à partir de `main`, échoue ou n'affiche
   rien : c'est normal, il sera remplacé.
4. Settings → **Environment Variables** (environnement *Production*) — voir le tableau complet
   en section 7. Pour le test :

| Variable | Valeur |
|---|---|
| `EBAY_ENVIRONMENT` | `sandbox` |
| `EBAY_CLIENT_ID` | App ID **sandbox** |
| `EBAY_CLIENT_SECRET` 🔒 | Cert ID **sandbox** |
| `EBAY_RU_NAME` | RuName **sandbox** |
| `DATABASE_URL` 🔒 | chaîne de connexion Neon **de test** |
| `EBAY_MCP_TOKEN_KEY` 🔒 | section 3 |
| `CRON_SECRET` 🔒 | section 3 |
| `PUBLIC_URL` | `https://ADRESSE-DE-TEST` (sans `/` final) |

   🔒 = secret : coche « Sensitive » si Vercel le propose.
5. **Deploy**.
6. Settings → **Deployment Protection** : laisse la protection sur les *Preview* seulement ; la
   production doit rester accessible à Claude. Dans **Firewall**, ne pas activer le mode
   « Attack Challenge » ni un blocage des robots : Claude ne pourrait plus se connecter.

### 4.4 Vérifications après déploiement (2 minutes, dans ton navigateur)

| Adresse | Résultat attendu |
|---|---|
| `https://ADRESSE-DE-TEST/healthz` | `{"status":"ok"}` |
| `https://ADRESSE-DE-TEST/healthz/complet` | `{"status":"ok","base":"ok"}` (la base répond) |
| `https://ADRESSE-DE-TEST/` | page d'accueil ListingFlow avec l'adresse `…/mcp` |
| `https://ADRESSE-DE-TEST/.well-known/oauth-authorization-server` | un texte de configuration (JSON) |
| `https://ADRESSE-DE-TEST/mentions-legales` | page avec des encadrés jaunes « à compléter » |
| `https://ADRESSE-DE-TEST/cron/nettoyage` | `{"error":"non autorisé"}` (normal : protégé) |

Si une page affiche **« Configuration incomplète : … »**, le message donne le **nom** de la
variable à corriger (jamais sa valeur) : corrige-la dans Vercel puis **Redeploy**.

> Point à vérifier lors de ce premier déploiement : si `/healthz` répond mais que
> `/.well-known/oauth-authorization-server` ou `/documentation` donnent une erreur 404, c'est le
> routage Vercel (règle `rewrites` de `vercel.json`) qui ne transmet pas l'adresse d'origine.
> Note-le et transmets-moi la réponse affichée : c'est corrigeable sans toucher aux données.

### 4.5 Tester dans Claude (avec le compte de test eBay)

1. Claude (web) → **Paramètres → Connecteurs → Ajouter un connecteur personnalisé** →
   adresse `https://ADRESSE-DE-TEST/mcp`.
2. **Se connecter** → page « Connecter ton compte eBay » de ListingFlow → **Continuer vers eBay**
   → connexion avec l'**utilisateur de test sandbox** → retour automatique dans Claude.
3. Scénario de test conseillé (uniquement en sandbox) :
   1. « Liste mes annonces » (lecture seule).
   2. « Crée une annonce de test … » → Claude montre un **aperçu** ; rien n'est créé tant que tu
      n'as pas confirmé ; confirme.
   3. « Baisse le prix de cette annonce de 1 € » → aperçu → confirmation → vérifie le résultat.
   4. « Annule la dernière modification » → aperçu → confirmation.
   5. « Où en est l'opération ? » (outil `etat_operation`).
   6. Dans Claude, **Déconnecter** puis **Se connecter** à nouveau : tout doit refonctionner.
4. En cas de souci, note l'heure et l'identifiant d'opération (`op-…`), et regarde Vercel →
   projet → **Logs** (les journaux ne contiennent ni jetons, ni codes, ni secrets).
5. Bon à savoir sur le **sandbox** eBay :
   - le compte de test est **vide** au départ (aucune annonce) : commence donc par une création ;
   - s'il n'a pas de **politiques** (livraison, retour, paiement), Claude le dira
     (`lister_politiques`) : il faudra en créer une fois sur le site sandbox d'eBay ;
   - le sandbox d'eBay est parfois incomplet ou instable pour eBay France : une erreur venant
     d'eBay pendant ces essais n'est pas forcément un problème de ListingFlow. Note le message.

## 5. Mettre en ligne la PRODUCTION

À faire seulement quand le test sandbox est concluant.

1. **Offre Vercel** : Hobby est réservé à un usage non commercial et personnel. Passer en **Pro**
   avant d'ouvrir le service au public (décision déjà prise).
2. **Base Neon de production** (Francfort), séparée de celle de test.
3. **Clés eBay Production** de l'application dédiée, et un **RuName de production** avec :
   - *Privacy Policy URL* : `https://listingflow.vercel.app/confidentialite` ;
   - *Auth Accepted / Declined URL* : `https://listingflow.vercel.app/ebay/callback`.
4. **Projet Vercel `listingflow`** (adresse `listingflow.vercel.app`, si ce nom est libre), même
   réglages qu'en 4.3 mais avec les valeurs de production, `EBAY_ENVIRONMENT=production`,
   `PUBLIC_URL=https://listingflow.vercel.app`, **et** `EBAY_VERIFICATION_TOKEN` 🔒.
5. Vérifications de la section 4.4 sur l'adresse de production.
6. eBay → **Alerts & Notifications → Marketplace Account Deletion** (obligatoire en production) :
   - e-mail de contact ;
   - *Notification Endpoint* : `https://listingflow.vercel.app/ebay/account-deletion` ;
   - *Verification token* : la valeur de `EBAY_VERIFICATION_TOKEN` ;
   - enregistrer (eBay envoie un défi, le service répond seul), puis *Send Test Notification*.
7. Test dans Claude avec **ton** compte eBay, en **lecture seule** d'abord.
8. Plus tard : **Application Growth Check** chez eBay pour relever les quotas, puis ajuster
   `GLOBAL_TRADING_DAILY_LIMIT` (toujours **en dessous** du quota accordé).

## 6. La tâche de nettoyage quotidienne

`vercel.json` programme un appel à `/cron/nettoyage` **une fois par jour** (vers 03 h 17 UTC ;
l'heure exacte peut varier selon l'offre Vercel). Vercel l'appelle avec `CRON_SECRET` ; sans ce
secret, la tâche est refusée. Elle :

- supprime les sauvegardes et journaux d'opérations de **plus de 30 jours** ;
- efface les éléments expirés (jetons de confirmation, autorisations en cours, compteurs) ;
- efface **entièrement** les comptes vendeurs **inactifs depuis 12 mois** (connexion eBay,
  accès Claude, sauvegardes, opérations) ;
- écrit dans les journaux le nombre d'appels Trading du jour (pour surveiller le quota).

Elle ne tourne que sur la **production** de chaque projet Vercel, jamais sur les aperçus.

## 7. Toutes les variables d'environnement

🔒 = secret. « Défaut » = valeur utilisée si la variable est absente.

| Variable | Obligatoire | Rôle | Défaut |
|---|---|---|---|
| `EBAY_CLIENT_ID` | oui | App ID de l'application eBay dédiée | — |
| `EBAY_CLIENT_SECRET` 🔒 | oui | Cert ID de l'application eBay | — |
| `EBAY_RU_NAME` | oui | RuName (adresse de retour eBay) | — |
| `EBAY_ENVIRONMENT` | oui | `sandbox` ou `production` | `production` |
| `DATABASE_URL` 🔒 | oui | chaîne de connexion Neon | — |
| `EBAY_MCP_TOKEN_KEY` 🔒 | oui | clé de chiffrement des jetons eBay (section 3) | — |
| `CRON_SECRET` 🔒 | oui | protège la tâche de nettoyage | — (tâche refusée) |
| `PUBLIC_URL` | conseillé | adresse publique `https://…` sans chemin | adresse de production Vercel |
| `EBAY_VERIFICATION_TOKEN` 🔒 | production | notifications eBay de suppression de compte | — (notifications refusées) |
| `SERVICE_NAME` | non | nom affiché | `ListingFlow` |
| `SERVICE_DESCRIPTION` | non | phrase de présentation | « Assistant de gestion d'annonces pour vendeurs eBay » |
| `PUBLISHER_NAME` | non | éditeur | `Farouq Dib` |
| `SUPPORT_EMAIL` | non | e-mail de support public | `FAROUQDIB@gmail.com` |
| `PUBLISHER_ADDRESS` | avant ouverture | adresse postale (mentions légales). Une valeur qui ressemble à un texte de remplacement (`[…]`, « à compléter », « TODO ») est ignorée, jamais publiée | « à compléter » affiché |
| `PUBLISHER_STATUS` | avant ouverture | statut : particulier, ou entreprise + SIRET | « à compléter » affiché |
| `PUBLISHER_PHONE` | avant ouverture | téléphone de l'éditeur (mentions légales d'une personne physique) | « à compléter » affiché |
| `PUBLISHER_ANONYMOUS` | non | `true` : éditeur personne physique **non professionnel** qui garde l'anonymat (LCEN). Adresse et téléphone ne sont **jamais** publiés ; la page affiche l'hébergeur et la mention légale d'anonymat (identité communiquée à l'hébergeur) | `false` |
| `USER_DAILY_CALL_LIMIT` | non | appels eBay max par vendeur et par jour | `1000` |
| `GLOBAL_TRADING_DAILY_LIMIT` | non | appels Trading max par jour, tous vendeurs | `4500` |
| `MAX_LISTINGS_PER_OPERATION` | non | annonces max par opération (lots limités) | `100` |
| `FUNCTION_MAX_DURATION_SECONDS` | non | doit être **égal** au `maxDuration` de `vercel.json` | `300` |
| `OPERATION_TIME_BUDGET_SECONDS` | non | durée de travail d'une opération avant arrêt propre | `240` |
| `EBAY_MARKETPLACE_ID` | non | **doit** rester `EBAY_FR` (France uniquement) | `EBAY_FR` |
| `ACCESS_TOKEN_TTL_SECONDS` | non | durée d'un jeton d'accès Claude | `3600` |
| `REFRESH_TOKEN_TTL_DAYS` | non | durée d'un jeton de renouvellement Claude | `60` |
| `ALLOWED_REDIRECT_URIS` | non | autres adresses de retour OAuth autorisées (https) | Claude uniquement |
| `ALLOW_LOOPBACK_REDIRECTS` | non | `false` pour refuser les clients locaux (Claude Code, MCP Inspector) | `true` |
| `PERSO_EBAY_USERNAME` | non | pseudo(s) eBay autorisés sur le connecteur privé « messages et retours » (`/perso/mcp`), séparés par des virgules | vide = connecteur privé fermé |

Ne **pas** définir `EBAY_FULFILLMENT_POLICY_ID`, `EBAY_RETURN_POLICY_ID`, etc. : en ligne, les
politiques par défaut sont ignorées volontairement (elles n'appartiennent qu'à un vendeur).

Si tu passes en **Pro** et veux des opérations plus longues : mettre `maxDuration` à `800` dans
`vercel.json` **et** `FUNCTION_MAX_DURATION_SECONDS=800` (le budget passe alors à 740 s).

## 8. Points juridiques à vérifier avant l'ouverture publique

Les pages publiques affichent ces points dans des **encadrés jaunes**. Aucune information n'a été
inventée : il faut les fournir ou les faire valider (juriste, CNIL, conditions eBay).

1. **Statut de l'éditeur** : particulier ou entreprise (micro-entreprise, société) ; numéro SIRET
   le cas échéant → `PUBLISHER_STATUS`.
2. **Adresse postale** de l'éditeur (mentions légales, responsable du traitement) →
   `PUBLISHER_ADDRESS`. Un particulier peut, sous conditions, ne pas publier son adresse : à
   vérifier.
3. **Directeur de la publication** : Farouq Dib par défaut, à confirmer.
4. **Hébergeur** : coordonnées complètes de Vercel Inc. et de Neon à recopier depuis leurs pages
   légales officielles (page « Mentions légales »).
5. **RGPD** : base légale (exécution du service envisagée), durées de conservation (décidées :
   30 jours pour les sauvegardes, 12 mois maximum pour un compte inactif), **transferts hors UE** (Vercel et Neon sont des sociétés
   américaines : accords de traitement des données, clauses types / Data Privacy Framework),
   registre des traitements, procédure en cas de violation de données.
6. **Conditions d'utilisation** : gratuité ou tarifs, limitation de responsabilité, droit
   applicable et juridiction.
7. **Conditions eBay** : contrat de licence de l'API eBay, usage de la marque « eBay », données
   des vendeurs ; **Application Growth Check** avant d'avoir de nombreux utilisateurs.
8. **Offre Vercel** : Hobby = usage non commercial ; passer en Pro avant l'ouverture publique.
9. **Annuaire Claude** : la politique de confidentialité doit être définitive au moment de la
   soumission.

## 9. Informations qu'il faudra me donner (ou décider)

- Statut juridique et, si tu le souhaites, adresse postale à publier (ou décision de ne pas la publier).
- Nom définitif du projet Vercel de test et son adresse.
- Résultat des vérifications de la section 4.4 lors du premier déploiement de test.

Décisions déjà prises : comptes inactifs effacés après **12 mois** ; clients locaux (Claude Code,
MCP Inspector) **acceptés** (réglage par défaut, rien à faire).
- Plus tard : un logo / icône pour l'annuaire Claude.

## 10. Dépannage

| Symptôme | Cause probable | Que faire |
|---|---|---|
| « Configuration incomplète : … EBAY_MCP_TOKEN_KEY … » | variable absente ou mal copiée | la recopier (32 octets en base64), Redeploy |
| « Base de données injoignable » | `DATABASE_URL` erronée, base Neon supprimée ou en pause | vérifier la chaîne de connexion dans Neon |
| `/healthz/complet` lent la première fois | la base Neon se réveille | normal (quelques secondes) |
| Erreur eBay pendant la connexion (« invalid redirect » / RuName) | adresses du RuName différentes de `PUBLIC_URL/ebay/callback` | corriger le RuName chez eBay |
| « Cette connexion a expiré » | plus de 15 minutes entre l'accord et le retour d'eBay | recommencer depuis Claude |
| Claude n'arrive pas à se connecter | protection Vercel ou pare-feu actif sur la production | désactiver la protection pour la production (4.3 §6) |
| « Limite quotidienne du service atteinte pour ce compte » | 1 000 appels eBay atteints aujourd'hui | attendre minuit UTC, ou augmenter `USER_DAILY_CALL_LIMIT` |
| « limite quotidienne commune » | 4 500 appels Trading atteints (tous vendeurs) | attendre minuit UTC ; à terme, Application Growth Check |
| Opération « arretee_limite_duree » | durée maximale de Vercel atteinte | relancer la même demande pour les annonces « non_traitee » (rien n'a été touché) |
| Opération « interrompue » | instance coupée pendant un paquet | vérifier les annonces « non_traitee » avec lire_annonce avant de relancer |
| « Une opération d'écriture est déjà en cours » | une seule écriture à la fois par vendeur | attendre la fin (etat_operation) ; le verrou se libère seul au plus tard 6 minutes après une coupure |

## 11. En cas de fuite d'un secret

| Secret | Que faire |
|---|---|
| `EBAY_CLIENT_SECRET` | eBay → Application Keys → régénérer ; mettre la nouvelle valeur dans Vercel ; Redeploy |
| `DATABASE_URL` | Neon → réinitialiser le mot de passe ; mettre la nouvelle chaîne dans Vercel ; Redeploy |
| `EBAY_MCP_TOKEN_KEY` | en générer une nouvelle (section 3) ; Redeploy ; tous les vendeurs se reconnectent |
| `CRON_SECRET`, `EBAY_VERIFICATION_TOKEN` | en générer un nouveau ; mettre à jour Vercel (et eBay pour le second) ; Redeploy |

## Connecteur privé « messages et retours » (`/perso/mcp`)

Connecteur personnel, séparé de ListingFlow : 3 outils pour la messagerie eBay avec les acheteurs
(`messages_a_traiter`, `lire_conversation`, `repondre_message` en deux temps) et 3 outils pour les
retours (`retours_a_traiter`, `creer_bordereau_retour` en deux temps — payant —, `suivi_retour`). Il
n'est ouvert qu'aux comptes eBay listés dans `PERSO_EBAY_USERNAME` (tout autre compte voit une page de refus).

- Adresse à donner à Claude ou ChatGPT : `https://listingflow.fr/perso/mcp`.
- À la connexion, eBay demande en plus l'autorisation « messages » (`commerce.message`). Cette
  connexion eBay est rangée à part : reconnecter ListingFlow ne la remplace pas.
- ChatGPT : son adresse de retour est propre à chaque connecteur ; ajouter celle du connecteur
  privé dans `ALLOWED_REDIRECT_URIS` (séparée par une virgule), puis redéployer.
- Retours : eBay demande aussi l'autorisation « commandes » (`sell.fulfillment`) pour l'adresse et le
  téléphone de l'acheteur. Une connexion faite avant l'ajout des retours doit être refaite une fois.
- Réglages retours : **aucune variable Vercel**. Ce sont ceux d'EBAY MANAGER (Paramètres → Retours :
  clés Boxtal, adresse, point relais, colis), envoyés par son bouton « Envoyer au connecteur Claude »
  vers `POST /perso/reglages-retour`, authentifié par le jeton eBay d'EBAY MANAGER (compte du
  propriétaire vérifié auprès d'eBay, jeton ni stocké ni journalisé). Stockés chiffrés en base avec
  `EBAY_MCP_TOKEN_KEY`, comme les jetons eBay.
- Bordereau : PDF chiffré en base (180 jours), servi par un lien `/perso/bordereau/<secret>` valable
  7 jours (secret masqué dans les journaux) ; `suivi_retour` en redonne un nouveau. Un seul achat par
  retour ; une réponse Boxtal incertaine bloque tout rachat tant que le vendeur n'a pas vérifié.
- ListingFlow (`/mcp`) n'est pas modifié : mêmes 12 outils, mêmes autorisations eBay.
