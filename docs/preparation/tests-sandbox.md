# Plan de tests sandbox — création, modification, annulation

> **Ne pas lancer avant ton accord explicite.** Tout se passe dans le **sandbox eBay**, avec un compte de test,
> sans aucune annonce réelle. Le site de production `listingflow-lilac.vercel.app` n'est pas utilisé.

## Prérequis

| # | Prérequis | Qui | Remarque |
|---|---|---|---|
| P1 | Clés **Sandbox** du jeu « SELL » (App ID, Cert ID) | toi | developer.ebay.com → Application Keys → Sandbox |
| P2 | **Utilisateur de test sandbox** (vendeur), si possible rattaché à eBay France | toi | developer.ebay.com → Sandbox user |
| P3 | **Politiques de vente** activées sur cet utilisateur, et 3 politiques (paiement, retour, livraison) valables pour **EBAY_FR** | toi, ou un script que je prépare (avec ton accord) | eBay : page « Business Policies Sandbox Opt-in » |
| P4 | Un **emplacement d'inventaire** (adresse d'expédition) sur le compte de test | script que je prépare (avec ton accord) | obligatoire pour publier une offre |
| P5 | Projet Vercel **séparé** `listingflow-sandbox` et base Neon **séparée** (une branche « sandbox ») | toi et moi, guidé | jamais la base de production |
| P6 | Réglages du projet sandbox : `EBAY_ENVIRONMENT=sandbox`, clés sandbox, nouveaux `EBAY_MCP_TOKEN_KEY` et `CRON_SECRET`, et `MAX_LISTINGS_PER_OPERATION=3` (pour le test de limite) | moi, avec ton accord | |
| P7 | **RuName sandbox** pointant vers l'adresse du projet sandbox (`…/ebay/callback`, `…/confidentialite`) | toi | |
| P8 | Connecteur Claude « ListingFlow sandbox » vers `https://<adresse-sandbox>/mcp` | toi | |
| P9 | Regarder la page [État des API eBay (sandbox)](https://developer.ebay.com/support/api-status/sandbox) le jour du test | moi | un incident connu sur `publishOffer` (erreur 25002) y figurait en novembre 2026 |

## Tests

Pour chaque test : je note l'heure et l'identifiant d'opération (`op-…`), et je contrôle les journaux Vercel
du projet sandbox (aucune erreur 5xx, aucun secret).

| # | Test | Étapes | Réussi si… |
|---|---|---|---|
| T0 | Connexion | Connecter le connecteur sandbox, puis autoriser chez eBay avec l'utilisateur de test | retour automatique dans Claude ; les 10 outils sont visibles |
| T1 | Lecture | `lister_politiques`, `quota_api`, `suggerer_categorie`, `exigences_categorie` | les 3 politiques et l'emplacement s'affichent ; aucune erreur |
| T2 | **Création** (1 annonce) | `creer_annonces` → aperçu → vérifier que **rien n'existe** sur eBay → confirmer → `etat_operation` | aperçu complet ; rien n'est créé avant la confirmation ; opération « terminée » ; annonce visible dans le sandbox ; `chercher_annonces` et `lire_annonce` retrouvent les bonnes valeurs |
| T3 | Refus de confirmation | Réutiliser le même jeton ; changer un paramètre avec le même jeton ; attendre plus de 10 minutes | les 3 cas sont refusés avec un message clair ; rien n'est écrit |
| T4 | **Modification** de prix | `modifier_annonces` (−1 €) → aperçu avant/après → confirmer | le nouveau prix est sur eBay ; une sauvegarde existe |
| T5 | Modification de contenu | Titre, description, une caractéristique, quantité | les valeurs sont exactes sur eBay et via `lire_annonce` |
| T6 | **Annulation** | `annuler_modification` sur les opérations de T4 et T5 → aperçu → confirmer | les valeurs d'avant sont **exactement** restaurées |
| T7 | Lot avec un échec | Modifier 3 annonces dont une avec une valeur refusée par eBay | les 2 bonnes sont appliquées ; l'échec est signalé annonce par annonce ; l'annulation ne restaure que ce qui a été écrit |
| T8 | Limite | Demander une opération sur 4 annonces (limite à 3 en sandbox) | refus explicite, rien n'est écrit |
| T9 | Reconnexion | Déconnecter puis reconnecter le connecteur | tout refonctionne, l'historique est intact |
| T10 | Séparation des vendeurs (facultatif) | Second utilisateur de test | il ne voit ni les opérations ni les sauvegardes du premier |

**Critère global :** chacun des 10 outils a été appelé au moins une fois depuis Claude. Le portail de
l'annuaire Claude demande de le confirmer (étape « Test & launch »).
