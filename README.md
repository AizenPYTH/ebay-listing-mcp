# ebay-listing-mcp

Serveur MCP local pour **Claude Desktop** qui fait deux choses, et seulement deux :

1. **créer** des annonces eBay à prix fixe ;
2. **modifier** des annonces eBay déjà en ligne.

Pas de messages, de commandes, de gestion de stock, d'impression, de statistiques ni de scraping.
C'est **Claude** qui rédige les titres, descriptions et caractéristiques : le serveur n'appelle aucune IA
(ni OpenAI, ni SerpAPI). Il tourne sur ton PC, lancé par Claude Desktop (transport stdio).

## Combien ça coûte ?

**0 € de fonctionnement.**

- Le serveur tourne sur ton PC : pas d'hébergement.
- Les API eBay sont gratuites (compte développeur gratuit). La seule limite est un quota d'appels par jour : s'il est
  atteint, rien n'est facturé, le serveur s'arrête proprement jusqu'au lendemain.
- Les photos sont hébergées gratuitement par eBay (eBay Picture Services).
- Aucune IA payante côté serveur : Claude travaille dans ton abonnement Claude habituel.

Restent les **frais vendeur eBay habituels**, les mêmes que sur le site : frais d'insertion au-delà des annonces
gratuites de ton abonnement, et commission sur les ventes. Le serveur n'active jamais d'option payante.
**Garde-fou :** avant de publier, il demande à eBay les frais d'insertion. Une annonce qui en coûterait n'est **pas
publiée** : elle reste en brouillon invisible, sauf si tu le demandes explicitement (`autoriserFrais: true`).

## Prérequis

- Windows 10/11 (fonctionne aussi sur macOS et Linux).
- [Node.js](https://nodejs.org) **20.12 ou plus récent** (version LTS 22 conseillée).
- [Claude Desktop](https://claude.ai/download).
- Un compte développeur eBay (gratuit, [developer.ebay.com](https://developer.ebay.com)) avec un jeu de clés
  **Production** : *Client ID*, *Client Secret* et un *RuName*.

## Installation

```bash
git clone https://github.com/AizenPYTH/ebay-listing-mcp.git
cd ebay-listing-mcp
npm install
npm run build
```

## 1. Identifiants de ton application eBay

Sur [developer.ebay.com](https://developer.ebay.com) → *Application Keys* (Production) :

- **Client ID** (App ID) et **Client Secret** (Cert ID) ;
- **RuName** : *User Tokens* → *Get a Token from eBay via Your Application* → ajoute ou réutilise un RuName.
  Le champ *Your auth accepted URL* doit être une page **https** ; n'importe laquelle convient, par exemple
  la page de ta boutique. Tu copieras simplement l'adresse de cette page après la connexion.

Copie `.env.example` en `.env` dans le dossier du projet et remplis :

```ini
EBAY_CLIENT_ID=...
EBAY_CLIENT_SECRET=...
EBAY_RU_NAME=...
```

Le fichier `.env` n'est jamais commité (il est dans `.gitignore`). Un fichier `.env.local` (celui qu'écrit
`neon init` avec `DATABASE_URL`) est lu aussi, avant `.env`, et n'est jamais commité non plus. Autre possibilité : un fichier `config.json` dans
le dossier de données, `%APPDATA%\ebay-listing-mcp\config.json` sous Windows :

```json
{ "clientId": "...", "clientSecret": "...", "ruName": "..." }
```

Les variables d'environnement l'emportent sur `config.json`. Les identifiants ne sont **jamais** dans le code.

Facultatif : politiques et lieu d'expédition par défaut pour les créations (identifiants donnés par l'outil
`lister_politiques`) :

```ini
EBAY_FULFILLMENT_POLICY_ID=...
EBAY_RETURN_POLICY_ID=...
EBAY_PAYMENT_POLICY_ID=...
EBAY_MERCHANT_LOCATION_KEY=...
```

## 2. Connexion de ton compte vendeur

```bash
npm run login
```

1. Une page eBay s'ouvre (sinon, copie le lien affiché dans le navigateur).
2. Connecte-toi avec le **compte vendeur** (ex. snowolfstore) et accepte.
3. Tu arrives sur la page « auth accepted » : **copie l'adresse complète** de la barre d'adresse et colle-la dans le
   terminal.

Le jeton de renouvellement est **chiffré** (AES-256-GCM) dans `%APPDATA%\ebay-listing-mcp\sellers\default\tokens.enc`.
La clé de chiffrement est rangée dans le **Gestionnaire d'identification Windows**. La connexion dure environ
18 mois ; relance `npm run login` quand elle expire.

Autres commandes :

```bash
npm run status
```

```bash
node dist/cli.js logout
```

`status` affiche la configuration et la connexion (sans aucun secret). `logout` oublie la connexion sur ce PC.
Après `npm link`, ces commandes existent aussi sous la forme `ebay-listing-mcp login`, `ebay-listing-mcp status`, etc.

## 3. Configuration de Claude Desktop

```bash
node dist/cli.js claude-config
```

Cette commande affiche le bloc à coller dans `claude_desktop_config.json` (Claude Desktop → *Paramètres* →
*Développeur* → *Modifier la config*). Il ressemble à ceci :

```json
{
  "mcpServers": {
    "ebay-listing": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\moi\\ebay-listing-mcp\\dist\\cli.js"]
    }
  }
}
```

Redémarre complètement Claude Desktop (icône de la barre des tâches → Quitter). Les outils eBay apparaissent dans
le menu des outils.

## Outils

| Outil | Rôle | Écrit sur eBay ? |
| --- | --- | --- |
| `chercher_annonces` | Retrouver tes annonces actives par mot-clé, SKU ou numéro | non |
| `lire_annonce` | Détail complet d'une annonce et l'API qui la gère (Inventory ou Trading) | non |
| `suggerer_categorie` | Catégories suggérées pour un titre | non |
| `exigences_categorie` | Caractéristiques obligatoires et recommandées, états autorisés | non |
| `lister_politiques` | Politiques d'expédition, de retour et de paiement, lieux d'expédition | non |
| `quota_api` | Appels eBay restants aujourd'hui | non |
| `etat_operation` | Suivi d'une opération longue | non |
| `creer_annonces` | Créer 1 à 100 annonces (photos par URL https ou chemin local) | **oui**, en deux temps |
| `modifier_annonces` | Modifier 1 à 500 annonces : titre, description, caractéristiques, catégorie, prix, stock, photos, politiques | **oui**, en deux temps |
| `annuler_modification` | Restaurer depuis la sauvegarde | **oui**, en deux temps |

## Sécurité

- **Deux temps pour toute écriture.** Le premier appel ne modifie rien. Il renvoie un aperçu : avant/après, nombre
  d'annonces, appels estimés et quota restant. Il donne aussi un **jeton de confirmation**, lié à l'empreinte SHA-256
  des arguments, valable 10 minutes et utilisable une seule fois. L'écriture n'a lieu qu'avec `confirm: true`, ce
  jeton et **exactement** les mêmes arguments. Claude doit te montrer l'aperçu avant de confirmer.
- **Quota.** Un lot qui dépasse le quota restant du jour est refusé, avec une taille de lot conseillée. Le serveur
  limite aussi son débit (120 appels par minute par défaut).
- **Sauvegarde avant modification.** L'état des champs touchés est enregistré en JSON dans
  `%APPDATA%\ebay-listing-mcp\sellers\default\backups\` avant chaque écriture.
- **Annulation prudente.** `annuler_modification` ne restaure que les champs écrits par l'opération. Elle ne le fait
  que si leur valeur actuelle est encore celle écrite : par exemple, une quantité changée depuis par une vente n'est
  pas touchée, et c'est signalé.
- **Lots.** Les écritures se font par paquets : 25 annonces par appel Inventory, 4 par appel ReviseInventoryStatus.
  Un échec sur une annonce n'empêche pas les autres. Si eBay signale une limite, l'opération s'arrête proprement et
  les annonces restantes sont marquées « non traitée ». 500 annonces au maximum par appel, une seule écriture à la
  fois.
- **Opérations longues.** Elles continuent en arrière-plan. Claude les suit avec `etat_operation`.
- **Secrets.** Aucun jeton, aucun en-tête d'authentification ni Client Secret n'apparaît dans une réponse ou un
  message d'erreur : tout est masqué.
- **Choix de l'API.** Une annonce créée avec l'Inventory API est modifiée avec l'Inventory API. Les autres (créées sur
  le site, avec EBAY MANAGER, etc.) le sont avec la Trading API. Le choix est automatique.

## Exemples de demandes à Claude

- « Cherche mes annonces "coque iPhone 12" et montre-moi les prix. »
- « Lis l'annonce 2254… et propose un meilleur titre (80 caractères max) et une description plus claire. »
- « Baisse de 10 % le prix de toutes mes annonces "chargeur USB-C". »
- « Mets la quantité à 0 sur les SKU A12, A13 et A14. »
- « Crée une annonce pour cette coque neuve : photos `C:\Photos\coque1.jpg` et `C:\Photos\coque2.jpg`, prix 9,90 €,
  catégorie adaptée, caractéristiques obligatoires remplies. »
- « Annule l'opération op-20261209-101500-a1b2c3. »

Claude affiche d'abord l'aperçu. Rien n'est écrit tant que tu ne l'as pas validé.

## Premier essai sur 1 ou 2 vraies annonces

1. `npm run status` : vérifie les identifiants et la connexion.
2. Dans Claude Desktop : « Lis l'annonce <numéro> » sur une annonce sans variantes.
3. « Change le titre de l'annonce <numéro> en … » : contrôle l'aperçu, puis valide.
4. Vérifie l'annonce sur eBay, puis : « Annule cette opération » (aperçu, puis validation). Le titre d'origine revient.
5. Même chose avec un prix sur une 2e annonce, idéalement d'une autre source (une créée sur le site, une créée par
   l'Inventory API).
6. Création : une seule annonce de test, avec une petite quantité. Note le numéro renvoyé, puis termine-la depuis
   eBay si besoin. Les créations ne s'annulent pas avec `annuler_modification`.

## Limites de cette version

- Annonces **à variantes** : lecture seulement, modification refusée.
- Prix fixe uniquement (pas d'enchères), pas d'options payantes.
- Les créations ne s'annulent pas avec `annuler_modification` : il faut terminer l'annonce sur eBay.
- Les catégories qui exigent des « descripteurs d'état » (cartes à collectionner, etc.) ne sont pas gérées.
- Pas de poids ni de dimensions de colis : utilise des politiques d'expédition à frais fixes.
- Connexion par copier-coller de l'URL de retour (eBay exige une adresse https pour le retour).
- Un seul compte vendeur par installation. La couche eBay est prête pour plusieurs vendeurs (un jeton par vendeur)
  pour un futur serveur en ligne.
- Quota Trading API par défaut : environ 5 000 appels par jour. Une demande d'augmentation gratuite est possible
  chez eBay (*Application Growth Check*).

## Où sont les données ?

Le dossier de données est `%APPDATA%\ebay-listing-mcp` sous Windows. Il se change avec `EBAY_MCP_DATA_DIR`.

- `config.json` : configuration facultative.
- `sellers/default/tokens.enc` : jeton chiffré.
- `sellers/default/backups/` : sauvegardes avant modification.
- `sellers/default/operations/` : suivi des opérations.
- `cache/` : catégories, caractéristiques et états (24 h).

## Connecteur en ligne ListingFlow (Claude sur le web) — en préparation

**ListingFlow**, la version hébergée utilisable dans Claude sur le web par plusieurs vendeurs
(chacun avec son propre compte eBay), est sur la branche `connecteur-distant` :

- mise en ligne sur **Vercel + Neon**, pas à pas (sandbox puis production) : [`docs/vercel.md`](docs/vercel.md) ;
- plan, architecture, risques et décisions : [`docs/connecteur-distant.md`](docs/connecteur-distant.md) ;
- variante serveur permanent (Docker) et soumission à l'annuaire : [`docs/deploiement.md`](docs/deploiement.md).

En ligne, tout l'état est dans PostgreSQL (aucun fichier sur le serveur), les photos doivent être
des URL https (les chemins de fichiers sont refusés), et le service est limité à eBay France.

## Développement

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run lint
```

Les tests simulent eBay : aucun appel réseau réel n'est possible pendant les tests. Ils couvrent le jeton de
confirmation, le quota, la sauvegarde et l'annulation, les échecs partiels, l'arrêt sur limite eBay, le choix
Inventory/Trading, le garde-fou des frais et le masquage des secrets.
