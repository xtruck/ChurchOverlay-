# ChurchOverlay — Guide de l'utilisateur

Ce guide s'adresse à l'équipe technique de l'église : la personne qui installe
ChurchOverlay et celle qui le pilote pendant le culte. Il ne demande aucune
connaissance en programmation.

ChurchOverlay écoute la prédication, reconnaît les versets cités (« Jean 3:16 »,
« Romains chapitre 8 verset 28 »…) et les affiche à l'écran : dans OBS pour le
direct, et sur le vidéoprojecteur de la salle.

---

## 1. Ce qu'il faut avant de commencer

- **Un ordinateur Windows 10 ou 11 (64 bits).** 8 Go de mémoire conseillés.
- **Un micro relié à l'ordinateur** : une sortie de la console de son, ou un
  micro USB. La voix du prédicateur doit être nette.
- **Une connexion internet** pendant le culte pour la transcription la plus
  rapide. Un secours hors ligne existe (voir la partie 7).
- **Une clé Groq ou Deepgram** pour la transcription (voir la partie 3).
- **OBS Studio** si vous diffusez le culte en direct. Facultatif pour un simple
  affichage en salle.

## 2. Installer l'application

1. Téléchargez le fichier `ChurchOverlay Setup x.y.z.exe` fourni.
2. Double-cliquez dessus.
3. Windows peut afficher « Windows a protégé votre ordinateur ». C'est normal
   pour un logiciel qui n'est pas encore signé : cliquez sur
   **Informations complémentaires**, puis sur **Exécuter quand même**.
4. L'installation se termine seule et ChurchOverlay s'ouvre.

Pour vérifier que le fichier n'a pas été modifié, comparez son empreinte avec
celle publiée sur la page de la version (fichier `SHA256SUMS.txt`). Dans
PowerShell :

```powershell
Get-FileHash ".\ChurchOverlay Setup 1.1.0.exe" -Algorithm SHA256
```

## 3. Premier lancement : l'écran « Configurer ChurchOverlay »

Il n'apparaît qu'une fois. Sur un Windows en français, il s'affiche en français.

- **Clé API Groq** ou **Clé API Deepgram** : il en faut au moins une.
  - Groq propose une offre gratuite : créez un compte sur console.groq.com,
    ouvrez *API Keys*, puis *Create API Key*, et copiez la clé (elle commence
    par `gsk_`).
  - Deepgram donne l'affichage le plus rapide. Avec les deux clés, Deepgram
    travaille et Groq prend le relais en cas de panne.
  - Les clés sont chiffrées et gardées sur cet ordinateur seulement.
- **Clé API Anthropic** : facultative. Elle active les assistants IA (résumé du
  culte, notes, traduction). Le texte de la prédication est alors envoyé à
  Anthropic.
- **Langue d'affichage des versets** : *Français uniquement*, *Anglais
  uniquement* ou *Bilingue*. La traduction française par défaut est la Louis
  Segond 1910.
- **Langue de l'interface** : français ou anglais.
- **Réactivité audio** : laissez *Équilibré (recommandé)*. Choisissez *Robuste*
  pour une salle bruyante.
- **Télécommande sur téléphone** : à cocher seulement si le réseau WiFi est
  celui de l'église et qu'il est protégé par un mot de passe.
- **Nom de l'église** et **couleur d'accent** : facultatifs, pour personnaliser
  l'affichage.

Cliquez sur **Enregistrer et continuer**. La console du culte s'ouvre.

Tout se modifie ensuite dans **Paramètres** (dernière icône de la barre de
gauche).

## 4. Brancher OBS (diffusion en direct)

1. Dans ChurchOverlay, ouvrez **Paramètres**. Dans le panneau **Incrustation
   OBS**, cliquez sur **Copier** à côté de l'*URL de l'incrustation*.
2. Dans OBS : **Sources** → **+** → **Navigateur** (Source navigateur).
3. Collez l'adresse dans **URL**, mettez **Largeur 1920** et **Hauteur 1080**,
   puis validez.
4. Placez cette source au-dessus de votre caméra. Le fond est transparent :
   seul le verset apparaît.

Si vous cliquez sur **Renouveler le jeton viewer**, l'ancienne adresse cesse de
fonctionner : recollez la nouvelle dans OBS.

## 5. Afficher sur le vidéoprojecteur de la salle

1. Branchez le vidéoprojecteur ou le second écran.
2. Ouvrez la vue **Incrustation** (barre de gauche). Dans le panneau **Écran
   Salle (Vidéoprojecteur)**, choisissez l'**Écran
   cible**, puis **Ouvrir l'Écran Salle**.
3. Une fenêtre plein écran à fond noir s'ouvre sur cet écran.

## 6. Pendant le culte

### Avant de commencer

- Lancez **la vérification pré-culte** (dans Paramètres, partie *Vérification
  pré-culte, Journaux & Mises à jour*). Elle teste le micro, la connexion et les
  clés.
- Cliquez sur **Démarrer l'écoute**. Pendant une seconde et demie, l'application
  mesure le bruit de la salle (« Calibrage au bruit de la salle… ») : restez
  silencieux pendant ce temps.
- Regardez l'indicateur du micro : **Bon niveau** est ce qu'il faut. S'il
  indique *Trop faible* ou *Saturation*, réglez le niveau à la console.

### Deux façons de travailler

En haut de la console, le réglage **Détection** propose :

- **Auto** : chaque verset reconnu s'affiche tout de suite.
- **Vérifier** : chaque verset attend dans la **File des versets** et vous
  décidez de l'afficher. Conseillé pour les premiers cultes.

Un verset reconnu sans que la référence ait été dite (une citation de mémoire,
une lecture) n'est **jamais** affiché seul : il attend toujours votre
confirmation, avec la phrase entendue.

### Gestes utiles

| Action | Raccourci |
|---|---|
| Afficher le verset en attente | Ctrl + Entrée |
| Effacer l'écran de l'assemblée | Maj + Échap |
| Saisir une référence à la main | Ctrl + K ou / |
| Verset précédent / suivant | Alt + ← / Alt + → |
| Réafficher un verset récent | Alt + 1 à 9 |
| Démarrer / arrêter l'écoute | Ctrl + Maj + M |
| Scène suivante / précédente du déroulé | Page suivante / Page précédente |
| Changer de vue | Ctrl + 1 à 6 |

L'indicateur **À l'antenne / Hors antenne** en haut vous dit toujours si quelque
chose est affiché pour l'assemblée.

### Salle bruyante, louange, prière en langues

Dans le panneau du micro, le réglage **Salle bruyante / langues** propose *Normal*, *Salle bruyante
(musique, foule)* et *Prière en langues*. Pendant la louange ou la prière,
choisissez l'un des deux derniers pour éviter les fausses détections, puis
repassez sur **Normal** quand la prédication reprend.

## 7. Le secours hors ligne

Si internet coupe pendant le culte, ChurchOverlay peut continuer à transcrire
sur l'ordinateur.

1. Dans **Paramètres**, partie **Secours hors ligne**, choisissez le moteur :
   *Léger* (ordinateurs modestes) ou *Précis* (plus gourmand).
2. Cliquez sur **Télécharger**. À faire une fois, avant le culte, avec une bonne
   connexion.
3. Cochez **Utiliser en secours automatique**.

Le secours est plus lent et un peu moins précis que la transcription en ligne :
il sert à ne pas perdre le culte quand la connexion tombe. Essayez-le pendant
une répétition avant de compter dessus.

## 8. Après le culte

Ces boutons se trouvent dans la vue **En direct**, sous les notes.

- **Générer le résumé du service** (avec la clé Anthropic ou Groq selon le
  service IA choisi) : thème, points clés et versets. Vous pouvez le corriger en
  mode **Édition**, puis **Exporter en PDF…**.
- **Exporter les notes et les cartes…** : notes du sermon et cartes de citation
  à partager.
- **Exporter le service** : la liste des versets affichés.
- **Exporter la transcription** : le texte complet entendu.
- La vue **Historique** garde chaque verset affiché, tous cultes confondus.

Les contenus produits par l'IA sont marqués comme tels : relisez-les avant de
les publier.

## 9. Autres possibilités

- **Bibliothèque multimédia** : images, vidéos et audio à afficher. Faites
  glisser les fichiers depuis Windows. Le titre de chaque fichier peut aussi
  servir de commande vocale.
- **Déroulé et scènes** : préparez l'ordre du culte et avancez scène par scène,
  même avec une télécommande de présentation.
- **Bible** : parcourez et affichez n'importe quel passage à la main.
- **Incrustation** : choisissez le style, les couleurs, le logo et la position
  du verset à l'écran.
- **Télécommande téléphone** : pilotez l'affichage depuis un téléphone sur le
  même WiFi.

## 10. En cas de problème

| Ce que vous voyez | Que faire |
|---|---|
| « Aucun signal » | Vérifiez que le micro est allumé et que la bonne entrée est choisie dans Windows. |
| « AUCUN SON n'arrive dans l'application » | Vérifiez le câble ou l'appareil, puis **Arrêter** et **Démarrer l'écoute**. |
| « Rien n'a été transcrit depuis 30 s » | Vérifiez internet et la clé dans Paramètres. Activez le secours hors ligne. |
| Les versets s'affichent trop vite ou à tort | Passez la **Détection** sur **Vérifier**. |
| OBS n'affiche rien | Recopiez l'URL de l'incrustation dans la source navigateur, et vérifiez que la source est au-dessus de la caméra. |
| Windows bloque l'installation | Voir la partie 2 : *Informations complémentaires*, puis *Exécuter quand même*. |

Pour demander de l'aide, envoyez les fichiers du journal :

- **Exporter les diagnostics** (vue En direct) ou **Exporter les journaux
  nettoyés (60 min)** (Paramètres). Les clés sont retirées automatiquement.
- Les journaux se trouvent aussi dans `%APPDATA%\ChurchOverlay\logs\`.

## 11. Mises à jour

Dans Paramètres, partie *Vérification pré-culte, Journaux & Mises à jour*,
cliquez sur **Vérifier les mises à jour**. Si une nouvelle version
existe, l'application ouvre sa page : téléchargez le nouvel installeur et
lancez-le par-dessus l'ancien. Vos réglages et vos clés sont conservés.
