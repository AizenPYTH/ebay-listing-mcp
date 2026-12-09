# ListingFlow — préparation du lancement

État au 9 décembre 2026. Adresse du service : `https://listingflow-lilac.vercel.app`

Légende : ✅ fait ou vérifié · 👤 à faire par toi · 🤖 je peux le faire, **après ton accord** · ⚖️ à faire valider (juriste, CNIL, textes officiels)

> Règle pour tout ce document : ne m'envoie jamais un mot de passe, un code à 6 chiffres, un QR code, un code de
> secours, une clé ou ton adresse postale dans le chat. Ces valeurs se tapent **uniquement** dans les écrans de
> Vercel, Neon ou eBay.

---

## 1. Double authentification (2FA) 👤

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

## 2. Clé API Neon

**Vérifié ✅ : elle n'est plus nécessaire.**

- Elle n'a servi qu'à relier le projet Neon à ListingFlow depuis cette session (commande `neon init`).
- Le site en ligne ne l'utilise pas. Il utilise `DATABASE_URL`, qui contient le mot de passe de la base, et ce
  mot de passe est **différent** de la clé API. Supprimer la clé **ne coupe pas** la base de données.
- Aucun fichier du projet, aucun réglage Vercel et aucun fichier de configuration Neon de cette machine n'utilise
  ou ne contient `NEON_API_KEY`.
- Seule conséquence : si tu veux un jour que je crée la branche « sandbox » depuis ici, il faudra créer une
  nouvelle clé temporaire.

**Où la supprimer (2 endroits) 👤 :**

1. **Chez Neon** : console Neon → menu de ton profil → **Account settings** → **API keys** → la clé créée
   aujourd'hui → **Revoke**. Si tu l'avais créée pour l'organisation : **Organization settings** → **API keys**.
2. **Dans Claude** : dans la barre de titre de cette session, ouvre le menu de l'environnement **« ListingFlow et
   eBay Manager »** → **Edit** → **Network secrets** → supprime **« Neon API key »**.
   Fais pareil pour **« Vercel token »** quand on aura fini avec Vercel. Il expire de toute façon 7 jours après sa
   création.

---

## 3. Vercel Pro ✅ vérifié

| Point | Résultat |
|---|---|
| Équipe du projet | `facteo` |
| Offre | **Pro**, statut **actif** |
| Projet `listingflow` dans cette équipe | oui |
| Région où tourne le service | Francfort (`fra1`) |
| Protection | aperçus seulement : la production reste accessible à Claude |

Optionnel grâce à Pro : autoriser des opérations plus longues (800 secondes au lieu de 300). Ce n'est pas nécessaire
maintenant, et il faudrait changer le code et un réglage.

---

## 4. Notifications eBay de suppression de compte

**Vérifié avant de commencer ✅**

- L'adresse `https://listingflow-lilac.vercel.app/ebay/account-deletion` répond correctement au « défi » d'eBay
  (réponse 200 avec une empreinte de 64 caractères).
- Le jeton de vérification déjà rangé dans Vercel fait 64 caractères. Il respecte la règle d'eBay : de 32 à 80
  caractères, avec seulement des lettres, des chiffres, `_` et `-`.

**Étapes (environ 5 minutes) 👤**

1. Va sur developer.ebay.com, puis ton jeu de clés **SELL** → **Production** → **Alerts & Notifications** (la
   page que tu m'as montrée).
2. Section **Marketplace Account Deletion** : désactive **« Exempted from Marketplace Account Deletion »**.
3. **Email to notify if marketplace account deletion notification endpoint is down** → **Edit** → une adresse
   que tu lis vraiment → enregistre.
4. **Marketplace account deletion notification endpoint** → **Edit** → colle exactement :
   `https://listingflow-lilac.vercel.app/ebay/account-deletion`
   (sans espace, sans `/` à la fin).
5. **Verification token** :
   - dans un autre onglet, ouvre Vercel → équipe **facteo** → projet **listingflow** → **Settings** →
     **Environment Variables** → `EBAY_VERIFICATION_TOKEN` ;
   - affiche la valeur et copie-la ;
   - colle-la **uniquement** dans le champ eBay.
6. **Save**. eBay envoie aussitôt un défi et ListingFlow répond tout seul. Si eBay affiche une erreur, recopie-moi
   le message exact, **sans le jeton**.
7. Clique sur **Send Test Notification**.
8. Dis-moi « c'est fait ». Je vérifierai dans les journaux Vercel que la notification de test est bien arrivée et
   a été acceptée.

**À savoir**

- Ce réglage vaut pour tout le jeu de clés **SELL**. Tes autres outils n'ont rien à faire : c'est ListingFlow
  qui recevra les notifications.
- eBay peut envoyer **beaucoup** de notifications, pas seulement pour tes vendeurs. Chacune coûte un tout petit
  appel sur Vercel : regardons ensemble la page **Usage** de Vercel quelques jours après.
- Si le site est en panne longtemps, eBay t'écrit à l'adresse de l'étape 3.
- Si tu changes un jour l'adresse du site (nom de domaine), il faudra aussi la changer ici.

---

## 5. Mentions légales — personne physique, option « anonymat » (choisie le 9 décembre 2026)

Choix : **option B** de la loi LCEN. Un éditeur personne physique agissant **à titre non professionnel** peut
ne publier que les coordonnées de l'hébergeur, à condition de lui avoir communiqué son identité.

| Élément | État |
|---|---|
| Éditeur | Farouq Dib, personne physique (`PUBLISHER_STATUS`) ✅ |
| Anonymat | `PUBLISHER_ANONYMOUS=true` ✅ : adresse et téléphone **jamais** publiés, même s'ils sont renseignés par erreur |
| Identité communiquée à l'hébergeur | ✅ adresse de facturation présente dans le compte Vercel (vérifiée par toi) |
| Contact | farouqdib@gmail.com (`SUPPORT_EMAIL`) ✅ |
| Directeur de la publication | Farouq Dib ✅ |
| Hébergeur | Vercel Inc., 440 N Barranca Avenue #4133, Covina, CA 91723, États-Unis ✅ (recopié de https://vercel.com/legal/privacy-notice) |
| Base de données | Neon, région de Francfort, sans adresse (cité comme prestataire dans la politique de confidentialité) ⚖️ |

⚖️ **À faire valider** : que ListingFlow (gratuit, sans revenu, édité par un particulier, mais destiné à des vendeurs)
relève bien d'une édition « à titre non professionnel ». Si ce n'est pas le cas : passer `PUBLISHER_ANONYMOUS` à
`false` et renseigner `PUBLISHER_ADDRESS` et `PUBLISHER_PHONE` dans Vercel (jamais dans le chat).

Texte de loi : https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000049568614

---|---|---|
| Éditeur | Farouq Dib, **personne physique** | nom déjà affiché ; `PUBLISHER_STATUS` = « Personne physique » ✅ |
| Adresse du domicile | `[ADRESSE POSTALE]` | `PUBLISHER_ADDRESS` 👤 dans Vercel |
| Téléphone | `[NUMÉRO DE TÉLÉPHONE]` | `PUBLISHER_PHONE` 👤 dans Vercel (réglage prévu dans le code ✅) |
| E-mail de contact | FAROUQDIB@gmail.com | déjà affiché ✅ |
| Directeur de la publication | Farouq Dib | confirmé ✅ |
| Hébergeur du site | Vercel Inc. — `[ADRESSE]` — `[TÉLÉPHONE]` | à recopier depuis la page légale **officielle** de Vercel |
| Hébergeur de la base de données | Neon — `[RAISON SOCIALE]` — `[ADRESSE]` — `[TÉLÉPHONE]` | à recopier depuis la page légale **officielle** de Neon |
| Responsable du traitement (RGPD) | Farouq Dib — `[ADRESSE POSTALE]` — e-mail | le même que l'éditeur |
| Marques | « eBay est une marque d'eBay Inc. — service non affilié à eBay Inc. ni à Anthropic » | déjà affiché ✅ |

⚖️ **À vérifier avant de décider de publier ton adresse et ton téléphone :** la loi française (LCEN) permet à
une personne physique qui édite un site **à titre non professionnel** de ne publier que les coordonnées de
l'hébergeur, à condition d'avoir donné son identité à cet hébergeur. Un service gratuit ouvert à d'autres
vendeurs entre-t-il dans ce cas ? C'est à faire confirmer (juriste, service-public.fr).

---

## 6. Politique de confidentialité — impératif avant d'ouvrir à d'autres vendeurs

Reporté, d'accord : rien de ceci ne bloque tant que tu es le seul utilisateur. **Avant d'ouvrir**, chaque point
doit être finalisé et vérifié :

1. **Responsable du traitement** : identité, adresse (voir point 5) et e-mail de contact.
2. **Liste exacte des données** : identifiant ou pseudo eBay, connexion eBay (jetons chiffrés), accès Claude
   (empreintes de jetons), sauvegardes d'annonces et journal des opérations, date de dernière activité, compteurs
   d'appels, journaux techniques de Vercel. 🤖 Je vérifierai que la page correspond **exactement** à ce que fait
   le code.
3. **Finalité et base légale** : l'exécution du service demandé par le vendeur ⚖️.
4. **Durées de conservation** :
   - 30 jours pour les sauvegardes et les opérations ;
   - effacement complet après 12 mois sans utilisation ;
   - effacement immédiat sur notification eBay ;
   - durée des journaux Vercel de ton offre Pro : **à vérifier et à écrire**.
5. **Destinataires et sous-traitants** : Vercel (hébergement), Neon (base de données), eBay (API), et Anthropic
   pour ce qui s'affiche dans les conversations Claude ⚖️ (formulation à valider).
6. **Transferts hors de l'Union européenne** : Vercel et Neon sont des sociétés américaines. Il faut citer leurs
   accords de traitement des données (DPA) et le mécanisme utilisé (Data Privacy Framework ou clauses
   contractuelles types) ⚖️.
7. **Droits RGPD** :
   - accès, rectification, effacement, limitation, portabilité, opposition ;
   - comment les exercer (par e-mail), avec une réponse sous un mois ;
   - droit de réclamation auprès de la CNIL.
8. **Sécurité** : chiffrement des jetons, HTTPS, 2FA sur les comptes d'administration (point 1).
9. **Cookies** : aucun aujourd'hui. À revoir si tu ajoutes un jour des statistiques de visite.
10. **En cas de fuite de données** : procédure écrite (notification à la CNIL sous 72 heures en cas de risque),
    et un **registre des traitements** (document interne, non publié).
11. Retirer **tous** les encadrés jaunes « à compléter » et l'avertissement « brouillon ».
12. Garder la même adresse `/confidentialite`. Elle est déjà déclarée chez eBay (page d'autorisation) et le sera
    dans l'annuaire Claude.

**Pourquoi c'est impératif :**
- eBay affiche ce lien sur la page où chaque vendeur autorise ListingFlow ;
- l'annuaire Claude exige une politique de confidentialité ;
- la loi (RGPD) s'applique dès que tu traites les données d'autres personnes.

---

## 7. Gratuit au lancement

✅ La page **Conditions** indique : « ListingFlow est gratuit. »

⚖️ Si le service devient payant un jour, il faudra mettre les conditions à jour **avant**.

✅ Clause « Responsabilité » et « Droit applicable et litiges » ajoutée aux Conditions (texte validé par
l'éditeur le 9 décembre 2026) ⚖️ à faire relire par un juriste avant l'ouverture à d'autres vendeurs.

---

## 8. Checklist eBay — contrat et nom/logo (à vérifier avant le lancement public)

À cocher en relisant les textes officiels : le **contrat de licence de l'API eBay** et la **politique de
propriété intellectuelle d'eBay**. Les liens sont en bas de page.

### Contrat de l'API

- [ ] Les clés (App ID, Cert ID) restent la propriété d'eBay : ne jamais les donner ni les transférer à quelqu'un
      d'autre.
- [ ] Les outils eBay servent seulement à faciliter l'utilisation d'eBay par toi et par tes utilisateurs.
- [ ] Les utilisateurs de ListingFlow doivent accepter des conditions compatibles avec celles d'eBay, qui est
      « tiers bénéficiaire » ⚖️. Retrouver la clause exacte et l'intégrer à la page Conditions.
- [ ] Les données eBay ne servent qu'au service. Elles ne sont jamais revendues ni partagées, et elles sont
      effacées à la demande ou sur notification (point 4).
- [ ] Les notifications de suppression de compte sont actives (point 4).
- [ ] Ne jamais contourner les quotas. Demander l'**Application Growth Check** avant d'avoir beaucoup
      d'utilisateurs.
- [ ] Affichage public de contenu eBay : le contrat a des règles particulières. ListingFlow n'affiche rien
      publiquement, à confirmer.
- [ ] La politique de confidentialité définitive est bien celle liée à la page d'autorisation eBay (RuName).

### Nom et logo

- [ ] **Aucun logo eBay**, ni sur le site, ni dans l'icône, ni dans la fiche de l'annuaire Claude : il faut une
      licence écrite d'eBay.
- [ ] **Aucune capture d'écran d'eBay**, y compris dans la documentation et la fiche de l'annuaire : il faut
      aussi une licence écrite.
- [x] « eBay » n'apparaît ni dans le nom du produit, ni dans l'adresse du site, ni dans le logo (ListingFlow).
- [ ] « eBay » est utilisé seulement pour décrire (« pour vendeurs eBay »), jamais avec « officiel »,
      « partenaire » ou « certifié eBay ».
- [x] La mention « eBay est une marque d'eBay Inc. — service non affilié » est déjà sur toutes les pages.
- [ ] Le logo et les couleurs de ListingFlow ne ressemblent pas à ceux d'eBay.
- [x] Même prudence pour Claude et Anthropic : la mention « non affilié » est déjà présente.
- [ ] La page d'autorisation eBay affiche « ListingFlow (SELL) » : vérifie que ça te convient.

---

## 9. Annuaire Claude

### Déjà prêt ✅

- Serveur en ligne, en HTTPS, joignable par Claude.
- Connexion OAuth 2.0 (inscription automatique, PKCE), avec les adresses de retour claude.ai et claude.com.
- Chacun des 10 outils a un titre et l'étiquette « lecture seule » ou « modifie des données ». Lecture et
  écriture sont des outils séparés (aucun outil fourre-tout).
- Messages d'erreur explicites. Le serveur n'appelle aucune IA.
- Pages Documentation et Support, e-mail de support.
- Test réel en lecture avec ton compte.

### Préparable dès maintenant (🤖 je peux le rédiger)

- La fiche :
  - nom (100 caractères au maximum) ;
  - phrase d'accroche (200 au maximum) ;
  - description (2 000 au maximum) ;
  - 1 à 5 catégories ;
  - cas d'usage : ce que fait ListingFlow, ce qu'il faut avant de se connecter (un compte vendeur eBay France),
    et le fait qu'il lit **et** modifie des données.
- L'identifiant de la fiche (*slug*) : il est **définitif** une fois publié. Je propose `listingflow`.
- Une icône originale, sans rien d'eBay 👤 (ou une proposition de ma part).
- Le guide d'installation et d'utilisation (base : la page `/documentation`). Une version anglaise est peut-être
  utile, à vérifier dans le portail.

### Décision à prendre avant de soumettre 👤

- **L'adresse définitive** : garder `listingflow-lilac.vercel.app` ou prendre un vrai nom de domaine ?
  Changer d'adresse après la publication est un « changement important » qu'il faut déclarer à Anthropic, avec
  un nouvel examen possible. Il faudrait aussi la changer chez eBay (RuName et point 4).

### Doit attendre

- Politique de confidentialité, conditions et mentions légales **définitives**, sans encadrés jaunes ni
  « brouillon » (points 5 à 7).
- Notifications eBay de suppression actives (point 4).
- 2FA sur les comptes (point 1).
- **Tests de tous les outils**, y compris création, modification et annulation : l'étape « Test & launch » du
  portail demande de confirmer que chaque outil a été appelé. Tu as reporté ces tests ; le mieux est de les faire
  sur le **sandbox eBay** (projet séparé, sans vraies annonces).
- Vérifications eBay, contrat et nom (point 8).

La soumission se fait depuis le portail développeur de Claude (`claude.ai/directory/manage` d'après la
documentation).

---

## Sources

- Vercel — double authentification : https://vercel.com/docs/two-factor-authentication
- Neon — comptes (2FA, passkeys) : https://neon.com/docs/manage/accounts
- eBay — suppression de compte : https://developer.ebay.com/develop/guides/marketplace-user-account-deletion.md
- eBay — page de réglage : https://www.developer.ebay.com/marketplace-account-deletion
- eBay — contrat de licence API : https://developer.ebay.com/develop/api-license-agreement
- eBay — propriété intellectuelle : https://www.ebay.com/help/policies/member-behavior-policies/ebays-intellectual-property-policy?id=4261
- Claude — soumission : https://claude.com/docs/connectors/building/submission
- Claude — checklist avant soumission : https://claude.com/docs/connectors/building/review-criteria
- Claude — politique de l'annuaire : https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy
