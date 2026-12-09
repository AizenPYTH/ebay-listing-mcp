# Politique de confidentialité de ListingFlow — BROUILLON DE TRAVAIL

> **BROUILLON — NE PAS PUBLIER EN L'ÉTAT.** Les passages marqués `⟦À OBTENIR …⟧` ou `⟦À DÉTERMINER …⟧`
> doivent être complétés à partir des sources indiquées en fin de document, puis l'ensemble doit être relu
> par un juriste. La page en ligne `/confidentialite` garde l'avertissement « Brouillon » tant que ce n'est
> pas fait.

Version de travail du 9 décembre 2026. Rédigée à partir du **code réel** de ListingFlow (branche
`connecteur-distant`) : chaque donnée listée ci-dessous existe dans le code, et aucune autre n'est collectée.

---

## 1. Responsable du traitement

Farouq Dib, personne physique, éditeur de ListingFlow.
Contact : farouqdib@gmail.com
`⟦À DÉTERMINER — juriste : l'anonymat prévu par la LCEN suffit-il ici, ou le RGPD (art. 13) impose-t-il
d'indiquer d'autres coordonnées (adresse postale) ? Voir questions-juriste.md, Q4.⟧`

## 2. Données traitées

| Donnée | Contenu exact | Pourquoi |
|---|---|---|
| Profil vendeur | identifiant de compte eBay, pseudo eBay, environnement (production/sandbox), date de connexion | rattacher l'accès au bon vendeur ; traiter les notifications eBay de suppression de compte |
| Connexion eBay | jetons d'accès et de renouvellement eBay, **chiffrés** (AES-256-GCM, clé distincte de la base) | agir sur tes annonces à ta demande |
| Accès Claude | inscription de l'application cliente (nom, adresses de retour) ; codes et jetons d'accès stockés uniquement sous forme d'**empreinte** non réversible | connecter Claude à ton compte ListingFlow |
| Jetons de confirmation | empreinte du jeton, outil concerné, paramètres de la demande | n'écrire sur eBay qu'après ta confirmation d'un aperçu |
| Sauvegardes d'annonces | pour chaque opération : identifiant d'annonce, SKU, valeurs avant / prévues / écrites des champs modifiés (titre, prix, quantité, description, caractéristiques, photos…), statut, message d'erreur éventuel | permettre l'annulation |
| Journal des opérations | outil utilisé, date, statut, résultat par annonce | suivre et reprendre une opération |
| Correspondance des annonces créées | identifiant d'annonce, SKU, identifiant d'offre | retrouver les annonces créées par ListingFlow |
| Photos envoyées | adresse (URL) des photos déposées chez eBay et date d'envoi | ne pas renvoyer deux fois la même photo |
| Activité | date de dernière utilisation | effacer les comptes inutilisés depuis 12 mois |
| Compteurs d'usage | nombre d'appels eBay du jour (par vendeur et au total) | appliquer les limites d'usage |
| Journaux du service | méthode, chemin, code de réponse, durée de chaque requête ; **ni adresse IP, ni identifiant de vendeur, ni jeton** dans les messages écrits par ListingFlow | fonctionnement et sécurité |
| Journaux de l'hébergeur | journaux techniques tenus par Vercel (requêtes, dont adresse IP) | sécurité et fonctionnement de la plateforme |

ListingFlow **ne traite pas** : commandes, messages, paiements, données d'acheteurs, historique de tes
conversations Claude. Il ne dépose **aucun cookie** et n'appelle **aucune intelligence artificielle**.

**Origine des données :** tes demandes faites dans Claude, et les API d'eBay que tu as autorisées.

## 3. Finalités et base légale

| Finalité | Base légale |
|---|---|
| Exécuter les demandes faites dans Claude sur tes annonces eBay | `⟦À DÉTERMINER — juriste⟧` |
| Sécurité et journaux techniques | `⟦À DÉTERMINER — juriste⟧` |
| Limites d'usage (protection du quota partagé) | `⟦À DÉTERMINER — juriste⟧` |
| Traitement des notifications eBay de suppression de compte | `⟦À DÉTERMINER — juriste⟧` |

## 4. Durées de conservation (vérifiées dans le code)

| Donnée | Durée |
|---|---|
| Sauvegardes et journal des opérations | 30 jours |
| Photos envoyées (adresses) | 30 jours |
| Jetons de confirmation | 10 minutes |
| Codes de connexion Claude | 5 minutes |
| Jetons d'accès Claude | 1 heure |
| Jetons de renouvellement Claude | 60 jours |
| Compteurs d'usage | 2 jours |
| Profil, connexion eBay, correspondance des annonces créées, date d'activité | jusqu'à ta demande d'effacement, la suppression de ton compte eBay (notification eBay : effacement **immédiat**) ou, au plus tard, **12 mois sans utilisation** (effacement automatique de toutes tes données) |
| Journaux de l'hébergeur (Vercel) | `⟦À OBTENIR — durée exacte pour l'offre Pro de l'équipe, voir tableau A1⟧` |

## 5. Destinataires et prestataires

- **Vercel Inc.** (hébergement ; le service s'exécute dans la région de Francfort).
- **Neon** (base de données PostgreSQL, région de Francfort). `⟦À OBTENIR — entité contractante exacte
  (Neon Inc. ou Databricks), voir tableau A3⟧`
- **eBay** : ListingFlow appelle les API d'eBay en ton nom. eBay traite ces données selon ses propres règles.
- **Anthropic (Claude)** : les résultats des outils s'affichent dans ta conversation Claude.
  `⟦À DÉTERMINER — juriste : formulation exacte du rôle d'Anthropic⟧`
- Aucune vente de données, aucune publicité.

## 6. Transferts hors de l'Union européenne

`⟦À OBTENIR — garanties applicables à Vercel (tableau A2) et à Neon (tableau A3), puis à faire valider⟧`

## 7. Sécurité

Connexions chiffrées (HTTPS) ; jetons eBay chiffrés ; jetons Claude stockés sous forme d'empreinte ;
données séparées par vendeur ; confirmation obligatoire avant toute écriture sur eBay ; limites d'usage ;
aucun secret dans les journaux.
`⟦À CONFIRMER — double authentification activée sur les comptes Vercel et Neon de l'éditeur⟧`

## 8. Tes droits

Tu peux demander l'accès à tes données, leur rectification, leur effacement, la limitation du traitement,
t'y opposer, ou demander leur portabilité, en écrivant à farouqdib@gmail.com. Une réponse t'est apportée
dans un délai d'un mois (RGPD, article 12). Tu peux aussi introduire une réclamation auprès de la CNIL
(www.cnil.fr).
`⟦À PRÉPARER — procédure interne pour traiter ces demandes (vérification d'identité, effacement complet)⟧`

## 9. Modifications

`⟦À DÉTERMINER — date de version et façon de prévenir les vendeurs d'un changement⟧`

---

## Annexe — informations manquantes : quoi obtenir, et où

| # | Information exacte à obtenir | Auprès de / où | Piste déjà trouvée (**à confirmer, ne pas recopier telle quelle**) |
|---|---|---|---|
| A1 | Durée de conservation des **journaux d'exécution** et des **journaux de requêtes** (avec adresse IP) pour l'offre **Pro** de l'équipe `facteo`, et si l'option *Observability Plus* est active | Documentation Vercel « Runtime Logs » et « Limits » ; tableau de bord Vercel → Observability ; support Vercel si besoin | la documentation indique 1 jour en Pro (30 jours avec Observability Plus) pour les journaux d'exécution ; la durée des journaux de requêtes n'a pas été trouvée |
| A2 | Mécanisme de transfert hors UE applicable à ton compte Vercel : certification Data Privacy Framework et/ou clauses contractuelles types (2021) ; confirmation que le DPA s'applique à ton offre Pro | vercel.com/legal/dpa (annexe 3) ; page Vercel « Security & Compliance » ; liste officielle du Data Privacy Framework ; liste des sous-traitants (Trust Center Vercel) | DPA : clauses contractuelles types 2021 ; Vercel annonce une certification DPF |
| A3 | **Entité contractante** de Neon depuis le rachat par Databricks, **DPA applicable**, mécanisme de transfert (DPF et/ou clauses types), liste des sous-traitants | neon.com/dpa ; FAQ Neon « contrat avec Databricks » ; page des sous-traitants Databricks | FAQ : le DPA Neon serait le DPA Databricks modifié par les conditions Neon ; DPF, puis clauses types en secours |
| A4 | Base légale de chaque finalité (section 3) | Juriste | — |
| A5 | Exigences du **contrat API eBay** sur la politique de confidentialité (version du 24 juin 2025) : « au moins aussi protectrice » que celle d'eBay ? mentions imposées ? | developer.ebay.com/join/api-license-agreement | les versions 2017-2018 exigeaient une politique publiée, cohérente avec celle d'eBay |
| A6 | Formulation du rôle d'Anthropic | Juriste ; conditions d'Anthropic | — |
| A7 | Coordonnées du responsable du traitement exigées par le RGPD en cas d'anonymat LCEN | Juriste | — |
| A8 | Confirmation de la 2FA | Toi | — |

Sources : [Vercel Runtime Logs](https://vercel.com/docs/logs/runtime) · [Vercel Limits](https://vercel.com/docs/limits) ·
[Vercel DPA](https://vercel.com/legal/dpa) · [Vercel Security & Compliance](https://vercel.com/docs/security/compliance) ·
[Neon DPA](https://neon.com/dpa) · [FAQ Neon / Databricks](https://neon.com/faqs/neon-contract-with-databricks) ·
[Sous-traitants Neon](https://neon.com/faqs/neon-subprocessors-list) · [Contrat API eBay](https://developer.ebay.com/join/api-license-agreement)
