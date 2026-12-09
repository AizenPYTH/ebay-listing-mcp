# ListingFlow — préparation du lancement

État au 9 décembre 2026. Adresse du service (provisoire) : `https://listingflow-lilac.vercel.app`

Légende : ✅ fait ou vérifié · 👤 à faire par toi · 🤖 je peux le faire, **après ton accord** · ⚖️ à faire valider (juriste, eBay, Anthropic)

> Règle pour tout ce document : ne m'envoie jamais un mot de passe, un code à 6 chiffres, un QR code, un code de
> secours, une clé ou ton adresse postale dans le chat. Ces valeurs se tapent **uniquement** dans les écrans de
> Vercel, Neon ou eBay.

> **ListingFlow n'est pas prêt pour d'autres vendeurs.** Les pages légales restent marquées « Brouillon » et les
> blocages listés en fin de document doivent être levés d'abord.

---

## Plan d'action, dans l'ordre

### A. Ce que je peux préparer ou vérifier seul (sans rien publier)

1. ✅ Brouillon complet de politique de confidentialité, avec la liste des informations à obtenir :
   [preparation/confidentialite-brouillon.md](preparation/confidentialite-brouillon.md)
2. ✅ Analyse des mentions légales et des Conditions, et questions au juriste :
   [preparation/questions-juriste.md](preparation/questions-juriste.md)
3. ✅ Checklist eBay (contrat API, nom et logo) avec les sources :
   [preparation/checklist-ebay.md](preparation/checklist-ebay.md)
4. ✅ Plan de tests sandbox (à ne lancer qu'avec ton accord) :
   [preparation/tests-sandbox.md](preparation/tests-sandbox.md)
5. ✅ Fiche de soumission à l'annuaire Claude (à ne pas soumettre) :
   [preparation/fiche-annuaire-claude.md](preparation/fiche-annuaire-claude.md)
6. 🤖 Vérifier dans le code le nombre de nouvelles tentatives après une erreur eBay (règle eBay : 2 au plus) et ce
   qui se passe quand un vendeur retire l'accès à ListingFlow chez eBay.
7. 🤖 Rédiger les documents internes : procédure pour les demandes RGPD (accès, effacement), programme de
   sécurité écrit, procédure en cas de fuite de données, registre des traitements.
8. 🤖 Versions anglaises de la fiche de l'annuaire et de la documentation.
9. 🤖 Scripts de préparation du sandbox (politiques de vente, emplacement d'inventaire), lancés seulement avec
   ton accord.

### B. Tes décisions et actions

1. 👤 Activer la 2FA sur **Vercel**, **Neon** et **GitHub** (guide en section 1), puis me dire « 2FA faite ».
2. 👤 Trouver un juriste et lui transmettre `questions-juriste.md` et `confidentialite-brouillon.md`.
3. 👤 Récupérer les informations A1 à A3 du brouillon de confidentialité (journaux Vercel, DPA Vercel et Neon),
   ou me laisser les chercher dans les pages publiques.
4. 👤 Décider de l'**adresse définitive** du site (garder `listingflow-lilac.vercel.app` ou prendre un nom de
   domaine) **avant** toute soumission à l'annuaire.
5. 👤 Facultatif : dans Vercel, renseigner « Farouq Dib » comme nom sur la facturation (aide pour R3 de
   `questions-juriste.md`).
6. 👤 Préparer le sandbox eBay quand tu seras prêt (clés sandbox, utilisateur de test, RuName sandbox), puis
   valider avec moi le projet Vercel et la branche Neon séparés.
7. 👤 Choisir ou valider une **icône** originale.
8. 👤 Supprimer « Vercel token » des Network secrets de l'environnement quand on aura fini avec Vercel (il expire
   vers le 16 décembre).

### C. À faire confirmer (juriste, eBay, Anthropic)

1. ⚖️ **Juriste** : les 13 questions de `questions-juriste.md` (anonymat LCEN, Neon, RGPD, base légale,
   transferts, clauses des Conditions).
2. ⚖️ **eBay** : usage du nom « eBay » dans la phrase d'accroche (page d'autorisation de marque) ; clause des
   utilisateurs finaux du contrat API ; conservation de l'identifiant de compte eBay ; plus tard,
   l'Application Growth Check.
3. ⚖️ **Anthropic** : compte de test pour les examinateurs (sandbox accepté ?) ; acceptation d'une API tierce ;
   portée de l'engagement « transactions financières ».

---

## 1. Double authentification (2FA) 👤 — non confirmée

Je ne peux ni l'activer à ta place ni vérifier qu'elle est active : Vercel et Neon ne donnent pas cette information
par leur API. Dis-moi simplement « 2FA faite » quand c'est terminé.

**Avant de commencer :** installe sur ton téléphone une application d'authentification (par exemple Google
Authenticator, Microsoft Authenticator, ou celle de ton gestionnaire de mots de passe).

### Vercel

1. Ouvre https://vercel.com/account/settings/authentication
2. Dans **Two-Factor Authentication**, lance la configuration de l'**Authenticator App**.
3. Scanne le QR code avec l'application du téléphone.
4. Tape **dans Vercel** le code à 6 chiffres affiché par l'application.
5. Enregistre les **codes de secours** (*recovery codes*). Imprime-les ou range-les dans un gestionnaire de mots de
   passe, jamais dans un e-mail, le chat ou le dépôt. Chaque code ne sert qu'une fois.
6. Vérifie que la page indique la 2FA **active** et l'Authenticator App **enregistrée**.
7. Facultatif : ajoute aussi une **passkey** (clé d'accès).
8. Facultatif (offre Pro) : équipe **facteo** → Settings → Security → imposer la 2FA à tous les membres.

Bon à savoir : Vercel rendra l'application d'authentification **obligatoire pour tous les comptes le
20 janvier 2027**.

### Neon

Ton compte Neon accepte deux façons de te connecter : **GitHub** et **e-mail** (identifiant Neon).

1. Console Neon → menu de ton profil → **Account settings**.
2. Section **Two-factor authentication** → configurer → scanne le QR code → tape le code à 6 chiffres dans Neon.
3. Facultatif : section **Passkeys**.
4. Comme tu peux aussi entrer dans Neon « avec GitHub », vérifie que la 2FA est active sur GitHub :
   https://github.com/settings/security

Bon à savoir : chez Neon, retirer la 2FA plus tard demande un code et ne prend effet qu'après 24 heures.

---

## 2. Clé API Neon ✅ fait

- Clé révoquée chez Neon et retirée des Network secrets de l'environnement (9 décembre 2026).
- Le site n'en avait pas besoin : il utilise `DATABASE_URL`, qui n'a pas été touchée.
- Pour créer un jour la branche « sandbox » depuis ici, il faudra une nouvelle clé temporaire.

---

## 3. Vercel Pro ✅ vérifié

| Point | Résultat |
|---|---|
| Équipe du projet | `facteo` |
| Offre | **Pro**, statut **actif** |
| Projet `listingflow` dans cette équipe | oui |
| Région où tourne le service | Francfort (`fra1`) |
| Protection | aperçus seulement : la production reste accessible à Claude |

---

## 4. Notifications eBay de suppression de compte ✅ fait

- Exemption retirée, adresse `https://listingflow-lilac.vercel.app/ebay/account-deletion` enregistrée chez eBay
  (jeu de clés **SELL**, production), jeton de vérification saisi depuis Vercel.
- Notification de test envoyée le 9 décembre 2026 à 14 h 35 : reçue et acceptée (vérifié dans les journaux Vercel).
- À surveiller : la page **Usage** de Vercel quelques jours après, car eBay envoie des notifications pour tous
  les comptes supprimés, pas seulement les tiens.
- Si l'adresse du site change un jour, il faudra la changer aussi ici.

---

## 5. Mentions légales — personne physique, option « anonymat » (choisie le 9 décembre 2026)

Choix : **option B** de la loi LCEN. Un éditeur personne physique agissant **à titre non professionnel** peut
ne publier que les coordonnées de l'hébergeur, à condition de lui avoir communiqué son identité.

| Élément | État |
|---|---|
| Éditeur | Farouq Dib, personne physique (`PUBLISHER_STATUS`) ✅ |
| Anonymat | `PUBLISHER_ANONYMOUS=true` ✅ : adresse et téléphone **jamais** publiés, même s'ils sont renseignés par erreur |
| Identité communiquée à l'hébergeur | adresse de facturation présente dans le compte Vercel (vérifiée par toi) ⚖️ suffisance à confirmer |
| Contact | farouqdib@gmail.com (`SUPPORT_EMAIL`) ✅ |
| Directeur de la publication | Farouq Dib ✅ |
| Hébergeur | Vercel Inc., 440 N Barranca Avenue #4133, Covina, CA 91723, États-Unis ✅ (recopié de https://vercel.com/legal/privacy-notice) |
| Base de données | Neon, région de Francfort, sans adresse ⚖️ |
| Marques | « eBay est une marque d'eBay Inc. — service non affilié à eBay Inc. ni à Anthropic » ✅ |

⚖️ **Non validé juridiquement.** Points ouverts dans
[preparation/questions-juriste.md](preparation/questions-juriste.md) : qualification « non professionnel »,
mention de Neon, identification auprès de Vercel, coordonnées RGPD. Si l'anonymat ne s'applique pas : passer
`PUBLISHER_ANONYMOUS` à `false` et renseigner `PUBLISHER_ADDRESS` et `PUBLISHER_PHONE` dans Vercel (jamais dans
le chat), après m'avoir montré le changement.

Texte de loi : https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000049568614

---

## 6. Politique de confidentialité ⛔ brouillon

Brouillon complet, aligné sur le code :
[preparation/confidentialite-brouillon.md](preparation/confidentialite-brouillon.md). Il reste :

- base légale de chaque finalité ⚖️ ;
- durée de conservation des journaux Vercel (offre Pro) ;
- garanties de transfert hors UE (Vercel, Neon) ;
- coordonnées du responsable du traitement compatibles avec l'anonymat ⚖️ ;
- rôle d'Anthropic ⚖️ ;
- procédure interne pour les demandes RGPD et en cas de fuite, registre des traitements (🤖 A7).

La page en ligne `/confidentialite` n'a **pas** été modifiée. Toute nouvelle version te sera montrée avant
publication. Garder la même adresse `/confidentialite` : elle est déjà déclarée chez eBay.

---

## 7. Conditions — gratuit au lancement

- ✅ « ListingFlow est gratuit. »
- ✅ Clauses « Responsabilité » et « Droit applicable et litiges » (texte validé par l'éditeur le 9 décembre 2026).
- ⚖️ Non relues par un juriste : vendeurs consommateurs, clause eBay pour les utilisateurs finaux (voir
  `questions-juriste.md`, R5 et R6).
- Si le service devient payant un jour, mettre les conditions à jour **avant**.

---

## 8. Checklist eBay — contrat et nom/logo

Détail, sources officielles et état de chaque point :
[preparation/checklist-ebay.md](preparation/checklist-ebay.md).

Peut bloquer l'ouverture publique : politique de confidentialité (#3), clause des utilisateurs finaux (#8),
« eBay » dans la phrase d'accroche (#14). Plus tard : Application Growth Check (#10) si le volume augmente.

Aucun réglage eBay ne sera modifié sans guide pas à pas et sans ta confirmation.

---

## 9. Annuaire Claude

Fiche préparée, **non soumise** :
[preparation/fiche-annuaire-claude.md](preparation/fiche-annuaire-claude.md).

Déjà prêt ✅ : serveur HTTPS, OAuth 2.0 (inscription automatique, PKCE), titres et annotations des 10 outils,
lecture et écriture séparées, messages d'erreur explicites, pages Documentation et Support, test réel en lecture.

Avant de soumettre : voir « Blocages » ci-dessous.

---

## Blocages

### Avant d'ouvrir ListingFlow à d'autres vendeurs

- Politique de confidentialité incomplète (base légale, journaux, transferts, responsable du traitement).
- Mentions légales et Conditions non validées par un juriste (anonymat, Neon, clauses face aux consommateurs).
- Contrat eBay : clause des utilisateurs finaux absente ; usage du nom « eBay » dans la phrase d'accroche à vérifier.
- 2FA non confirmée sur Vercel, Neon et GitHub.
- Avertissement « Brouillon » encore affiché (volontairement) sur les pages légales.

### Avant de soumettre à l'annuaire Claude

- Tous les blocages ci-dessus.
- Outils de création, modification et annulation jamais testés (tests sandbox à faire).
- Pas de compte de test avec des données d'exemple pour les examinateurs.
- Exemples de requêtes non encore vérifiés.
- Pas d'icône.
- Adresse définitive et *slug* non décidés.
- Questions à Anthropic sans réponse (compte de test, API tierce, transactions financières).

---

## Sources

- Vercel — double authentification : https://vercel.com/docs/two-factor-authentication
- Vercel — journaux d'exécution : https://vercel.com/docs/logs/runtime · limites : https://vercel.com/docs/limits
- Vercel — DPA : https://vercel.com/legal/dpa · conformité : https://vercel.com/docs/security/compliance
- Neon — comptes (2FA, passkeys) : https://neon.com/docs/manage/accounts
- Neon — DPA : https://neon.com/dpa · FAQ Databricks : https://neon.com/faqs/neon-contract-with-databricks
- LCEN, article 1-1 : https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000049568614
- eBay — suppression de compte : https://developer.ebay.com/develop/guides/marketplace-user-account-deletion.md
- eBay — contrat de licence API : https://developer.ebay.com/join/api-license-agreement
- eBay — Application Growth Check : https://developer.ebay.com/grow/application-growth-check
- eBay — propriété intellectuelle : https://www.ebay.com/help/policies/member-behavior-policies/ebays-intellectual-property-policy?id=4261
- eBay — autorisations de marque : https://brandpermission.ebay.com/faqs
- eBay — état des API (sandbox) : https://developer.ebay.com/support/api-status/sandbox
- Claude — soumission : https://claude.com/docs/connectors/building/submission
- Claude — checklist avant soumission : https://claude.com/docs/connectors/building/review-criteria
- Claude — tests : https://claude.com/docs/connectors/building/testing
- Claude — politique de l'annuaire : https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy
