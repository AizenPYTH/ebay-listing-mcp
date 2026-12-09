# Checklist eBay — contrat API, nom et logo (ListingFlow)

État au 9 décembre 2026. Légende : ✅ vérifié · ⏳ à vérifier · ⛔ peut bloquer l'ouverture publique.
**Aucun réglage eBay n'est modifié par cette checklist.**

> Le contrat API eBay a été mis à jour le **24 juin 2025**. Certains points ci-dessous viennent de versions
> plus anciennes (2017-2018) : relis toujours la version en ligne avant de cocher.

## Contrat API ([API License Agreement](https://developer.ebay.com/join/api-license-agreement))

| # | Règle | État pour ListingFlow |
|---|---|---|
| 1 | Les clés (App ID, Cert ID) restent la propriété d'eBay : confidentielles, jamais transférées à un tiers sans accord écrit | ✅ Côté technique : rangées comme secrets dans Vercel, jamais dans le code. ⏳ Le jeu « SELL » sert aussi à tes autres outils : vérifier qu'il n'y a pas de « tiers » au sens du contrat (tous ces outils sont à toi) |
| 2 | Ne pas collecter les identifiants de connexion et mots de passe eBay des utilisateurs | ✅ Connexion par OAuth eBay uniquement, aucun mot de passe vu. ⏳ ListingFlow garde l'**identifiant de compte eBay** et le **pseudo** pour relier chaque vendeur : vérifier que la clause vise seulement les identifiants de connexion |
| 3 | Publier une politique de confidentialité et la respecter, cohérente avec celle d'eBay (« au moins aussi protectrice » dans la version 2018) | ⛔ La politique n'est pas finalisée (voir confidentialite-brouillon.md) |
| 4 | Effacer les données personnelles à la demande d'eBay ou de l'utilisateur, quand elles ne sont plus nécessaires, ou à la fin de la participation au programme | ✅ Effacement automatique : sauvegardes 30 jours, comptes inactifs 12 mois, effacement immédiat sur notification eBay. ⏳ Procédure écrite pour les demandes faites par e-mail |
| 5 | Notifications de suppression de compte (abonnement ou exemption) | ✅ Abonnement actif, notification de test reçue et acceptée le 9 décembre 2026 à 14 h 35 ([guide eBay](https://developer.ebay.com/develop/guides/marketplace-user-account-deletion.md)) |
| 6 | Sécurité : programme de sécurité écrit, mesures techniques (chiffrement…) | ✅ Technique : HTTPS, jetons chiffrés AES-256-GCM, empreintes, séparation par vendeur. ⏳ Programme de sécurité **écrit** à rédiger ; 2FA à confirmer |
| 7 | Respect des quotas, sans contournement ; utilisation efficace des appels ; pas plus de 2 nouvelles tentatives en cas d'erreur d'infrastructure | ✅ Plafonds : 1 000 appels par vendeur et par jour, 2 500 appels Trading par jour au total. ⏳ Vérifier dans le code le nombre de nouvelles tentatives ([Growth Check](https://developer.ebay.com/grow/application-growth-check)) |
| 8 | Utilisateurs finaux liés par des conditions compatibles avec celles d'eBay (eBay « tiers bénéficiaire ») | ⛔ Clause absente des Conditions ; texte exact à retrouver dans le contrat |
| 9 | Règles d'affichage public du contenu eBay | ⏳ ListingFlow n'affiche rien publiquement (tout reste dans la conversation privée du vendeur), à confirmer |
| 10 | Application Growth Check avant de dépasser le quota par défaut (Trading : 5 000 appels par jour) | ⏳ Pas nécessaire tant que tu es seul ; à demander avant d'ouvrir largement ([demande](https://developer.ebay.com/api-docs/static/gs_request-an-application-growth.html), [limites](https://developer.ebay.com/develop/get-started/api-call-limits)) |

## Nom et logo eBay

Sources : [politique de propriété intellectuelle d'eBay](https://www.ebay.com/help/policies/member-behavior-policies/ebays-intellectual-property-policy?id=4261) ·
[FAQ des autorisations de marque](https://brandpermission.ebay.com/faqs) · [conditions d'usage de la marque](https://brandpermission.ebay.com/terms-use) ·
[demander une autorisation](https://brandpermission.ebay.com/requestpermission)

| # | Règle | État |
|---|---|---|
| 11 | Pas de **logo eBay** sans licence écrite (la FAQ précise : pas de logo eBay avec une application pour vendeurs) | ✅ Aucun logo eBay sur le site. ⏳ L'icône de l'annuaire Claude ne doit pas en contenir |
| 12 | Pas de **capture d'écran d'eBay** sans autorisation écrite | ⏳ À respecter dans la documentation et la fiche de l'annuaire |
| 13 | « eBay » interdit dans le **nom du produit** et dans un **nom de domaine** | ✅ ListingFlow, `listingflow-lilac.vercel.app` |
| 14 | Usage **descriptif** du nom autorisé pour indiquer la compatibilité (exemple de la FAQ : « [APP NAME] for eBay ») ; mais les conditions d'usage interdisent le nom dans les **slogans** | ⛔ La phrase d'accroche « Assistant de gestion d'annonces pour vendeurs eBay » doit être vérifiée, ou validée par eBay via la page d'autorisation |
| 15 | Ne pas laisser croire à un partenariat ou à une approbation d'eBay | ✅ Mention « service indépendant, non affilié à eBay Inc. ; « eBay » est une marque d'eBay Inc. » sur toutes les pages |
| 16 | La page d'autorisation eBay affiche « ListingFlow (SELL) » | ⏳ Vérifie que ce nom te convient |

## Ce qui peut bloquer l'ouverture publique

- **#3** : politique de confidentialité non finalisée.
- **#8** : clause pour les utilisateurs finaux absente.
- **#14** : usage du nom « eBay » dans la phrase d'accroche.
- **#10** : uniquement si le volume dépasse le quota par défaut.
