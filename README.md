<div align="center">

<img src="ui/icon.png" alt="" width="88">

# LiveChat

**Les vidéos, gifs et photos de votre salon Discord, directement sur l'écran de tout le monde.**

[Télécharger pour Windows ou Linux](https://github.com/nleyet/livechat/releases/latest)

## Avertissement

Ce projet est ENTIÈREMENT vibecodé, je l'ai rendu open-source dans le cas où quelqu'un souhaiterait s'en servir pour s'amuser ou comme base sans avoir à dépenser 20€ dans un abonnement Claude

</div>

![Une vidéo partagée depuis Twitter s'affiche dans un coin de l'écran](docs/ecran.png)

Quelqu'un poste une vidéo dans le salon : elle se joue dans un coin de l'écran de tous ceux qui ont LiveChat ouvert, par-dessus le bureau ou un jeu. Chacun choisit chez lui le coin, la taille et le volume. L'idée vient du LiveChat de la Cacabox, mais sans OBS.

## Ce qui s'affiche

- Les vidéos, gifs et photos envoyés dans le salon, et les liens directs vers un média.
- Les liens Twitter / X, avec le texte du tweet, et les liens YouTube, TikTok et Instagram.
- Les MP3 et autres sons, avec le nom du fichier à la place de l'image.
- Les messages sans média, si on coche l'option.

À côté du nom de la personne, une étiquette dit d'où vient le média : Twitter, YouTube, TikTok, Tenor… ou « Envoyé sur Discord » pour un fichier posté directement.

Les médias passent un par un, avec le temps restant, une barre de progression, le nombre de personnes en train de regarder (à côté de l'œil) et le nombre de médias en attente. Les messages des bots et des webhooks passent comme les autres.

Un message ne joue qu'un seul média : le tweet s'il y en a un, sinon le premier.

## Installer

1. Téléchargez `LiveChat-Setup-x.y.z.exe` depuis la [dernière version](https://github.com/nleyet/livechat/releases/latest) et lancez-le.
2. L'appli n'est pas signée. Si Windows affiche « Windows a protégé votre ordinateur », cliquez sur « Informations complémentaires » puis « Exécuter quand même ».
3. Un ami utilise déjà LiveChat ? Collez son code d'invitation, et c'est fini. Sinon, créez votre bot.

**Sous Linux**, prenez `LiveChat-x.y.z.AppImage`, rendez le fichier exécutable et lancez-le. Il y a aussi un `.deb`, qui ne se met pas à jour tout seul. La version Linux est récente et surtout testée automatiquement : dites-moi si quelque chose cloche.

Les mises à jour se téléchargent et s'installent toutes seules, quand rien n'est en cours de lecture. Pour ne pas attendre, il y a un bouton « Rechercher des mises à jour » dans les réglages. Vos réglages sont conservés.

![Les réglages : coin, taille, volume, durée des photos](docs/reglages.png)

## Créer le bot (une seule personne par groupe)

Il n'y a pas de serveur à héberger, mais il faut votre propre bot Discord, gratuit.

1. Sur le [portail Discord](https://discord.com/developers/applications), cliquez sur « New Application ».
2. Page « Bot », activez **Message Content Intent** et enregistrez. Sans ça, Discord cache les pièces jointes au bot.
3. Toujours page « Bot », cliquez sur « Reset Token » et copiez la clé.
4. Dans LiveChat, onglet Connexion, collez la clé, cliquez sur « Ajouter le bot à un serveur », puis choisissez le serveur et le salon.
5. Cliquez sur « Copier le code d'invitation » et envoyez-le à vos amis.

Ceux qui arrivent avec un code ne peuvent ni changer de salon, ni inviter d'autres gens depuis l'appli. Si vous changez de salon, redonnez-leur un code.

> [!WARNING]
> Le code d'invitation contient la clé du bot. Ne le donnez qu'à des gens de confiance, jamais dans un salon public. S'il fuite, « Reset Token » sur le portail le rend inutilisable.

## Bon à savoir

- Fermer la fenêtre laisse l'appli tourner. Pour la quitter : clic droit sur l'icône près de l'horloge.
- Pour passer un média, survolez-le et cliquez sur « Passer », ou faites `Ctrl + Alt + F10`. `Ctrl + Alt + F9` met en pause ou relance, avec un petit message à l'écran. Les deux raccourcis se changent dans les réglages ; sous Linux, ce sont `Ctrl + Maj + F10` et `Ctrl + Maj + F9` au départ. Partout ailleurs, les clics traversent la vidéo.
- Quand rien ne passe, l'appli ferme le moteur qui affiche les vidéos (celui d'Edge, déjà présent dans Windows) et n'utilise presque plus de mémoire.
- Le statut du bot, dans la liste des membres, et l'onglet Connexion disent combien de personnes ont LiveChat ouvert. Le nombre met une à deux minutes à suivre, un peu plus si un PC s'éteint d'un coup. Les versions avant la 2.1 ne sont pas comptées.
- Le nombre de personnes en train de regarder arrive deux ou trois secondes après le début, puis suit avec quelques secondes de retard. Seules les versions 2.2 et suivantes comptent.
- On peut aussi envoyer un média au bot en message privé : il s'affiche chez tout le monde, avec le pseudo de la personne. Seuls ceux qui ont accès au salon écouté peuvent le faire.
- En pause, les médias reçus sont ignorés, pas gardés pour plus tard.
- Un jeu en plein écran exclusif cache la vidéo. Mettez-le en « fenêtré sans bordure ».
- Les vidéos YouTube et TikTok s'arrêtent au bout de 10 minutes. Celles dont l'auteur interdit la lecture hors du site sont passées.
- Les stories Instagram et Twitch ne sont pas pris en charge. Un post Instagram à plusieurs images n'affiche que la première.
- Sous Linux, YouTube peut refuser de lire ses vidéos : son lecteur demande une identification que l'appli ne sait envoyer que sous Windows.

## Vie privée

- LiveChat n'a pas de serveur : chaque appli parle directement à Discord. La clé du bot est chiffrée sous Windows ; sous Linux, elle est dans un fichier que vous seul pouvez lire.
- Pour compter les personnes connectées, chaque appli garde chez Discord un emoji réservé au bot, que personne ne voit dans les salons. Son nom contient un identifiant tiré au hasard et l'heure, plus un code de quatre caractères pour le média à l'écran. Rien d'autre.
- Un lien vers un site inconnu n'est jamais ouvert directement : l'appli passe par la copie que Discord en garde.
- Les liens Twitter, YouTube et TikTok sont chargés depuis ces sites. Quand Twitter refuse de donner un tweet, l'appli le demande à [FxTwitter](https://github.com/FxEmbed/FxEmbed), un service tiers. Les vidéos TikTok viennent de [fxTikTok](https://github.com/okdargy/fxTikTok) et, s'il ne répond pas, du lecteur officiel. Les liens Instagram passent par OGInstagram : si ce service s'arrête, ils ne marcheront plus.

## Développer

L'appli est en Rust, avec [Tauri](https://tauri.app). Il faut [Rust](https://rustup.rs) et les [outils demandés par Tauri](https://tauri.app/start/prerequisites/). [Node.js 22](https://nodejs.org) ne sert qu'aux tests de bout en bout et à faire l'installeur.

```sh
git clone https://github.com/nleyet/livechat.git
cd livechat
cargo run                              # lancer l'appli
cargo test                             # tests unitaires
npx @tauri-apps/cli@2 build            # installeur, dans target/release/bundle/

npm install                            # pour les tests de bout en bout
cargo build --features test-port       # l'appli, avec une porte pour les tests
node test/e2e/run.js                   # face à un faux Discord local
node test/e2e/crowd.js                 # le compteur de personnes connectées
node test/e2e/live.js                  # de vrais liens, contre les vrais sites
```

| Fichier | Rôle |
|---|---|
| `src/core.rs` | Reçoit tout ce qui arrive et décide quoi afficher |
| `src/discord.rs` | Connexion à Discord |
| `src/crowd.rs` | Compte les personnes connectées et celles qui regardent |
| `src/shortcuts.rs` | Raccourcis clavier |
| `src/media.rs` | Trouve les médias dans un message |
| `src/links.rs` | Liens Twitter, YouTube, TikTok et Instagram |
| `src/overlay.rs` | Fenêtre des médias et bouton « Passer » |
| `src/updater.rs` | Mises à jour |
| `ui/` | Pages affichées dans les fenêtres |

**Publier une version** : changez `version` dans `Cargo.toml` et poussez sur `main`. GitHub Actions teste, construit et publie, puis les applis installées se mettent à jour. Dans un fork, changez aussi `FEED` dans `src/updater.rs`.

## Licence

[AGPL-3.0](LICENSE). Vous pouvez réutiliser et modifier le code, à condition de publier vos modifications sous la même licence.

LiveChat n'est affilié ni à Discord, ni à X, YouTube, TikTok ou Instagram, ni à la Cacabox.
