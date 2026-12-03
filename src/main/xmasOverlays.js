// The Christmas overlays (served from src/main/bot/public/xmas at /overlay/xmas/…), as they're
// listed on the OBS Overlays page. Stingers are video files: `file` is what "Save video" copies
// out for OBS, and `cutMs` is the transition point to type into OBS.
const P = '/overlay/xmas/';
const M = 'Christmas';

export const XMAS_STINGER_DIR = ['bot', 'public', 'xmas', 'stingers'];

export const xmasOverlays = [
  { id: 'xmas-cam-evergreen', name: 'Webcam frame · Evergreen', path: `${P}webcam.html?style=evergreen`, width: 1000, height: 620, description: 'Pine border with a lit garland, Santa hat and holly. Put your camera inside the window. Add &name=YourName for a name plate.' },
  { id: 'xmas-cam-candy', name: 'Webcam frame · Candy cane', path: `${P}webcam.html?style=candy`, width: 1000, height: 620, description: 'Moving candy-cane stripes, swinging baubles and a gingerbread friend. Add &name=YourName for a name plate.' },
  { id: 'xmas-cam-frost', name: 'Webcam frame · Frost', path: `${P}webcam.html?style=frost`, width: 1000, height: 620, description: 'Icy glass border, a snow drift on top, a snowman and snow falling around (never over your face).' },
  { id: 'xmas-subs-total', name: 'Sub count', path: `${P}counter.html?type=total`, width: 640, height: 220, description: 'Your real Twitch sub total. Checks Twitch every 2 minutes and goes up the moment someone subs. Add &goal=500 for a progress bar.' },
  { id: 'xmas-subs-today', name: 'Subs today', path: `${P}counter.html?type=today&goal=25`, width: 640, height: 240, description: 'New subs, resubs and gifted subs since midnight, live. Change goal=25 to your goal, or remove it to hide the bar.' },
  { id: 'xmas-goal', name: 'Santa’s sleigh sub goal', path: `${P}goal.html?goal=25&count=today`, width: 1400, height: 300, description: 'Santa rides the candy-cane track toward the presents as subs come in. Set goal=, and count=today or count=total.' },
  { id: 'xmas-subathon', name: 'Subathon countdown', path: `${P}subathon.html`, width: 1140, height: 340, description: 'The Subathon timer in a festive wreath card: time left, subs, bits, and a “+5:00” pop whenever time is added.' },
  { id: 'xmas-countdown', name: 'Christmas countdown', path: `${P}countdown.html`, width: 900, height: 300, description: 'Days, hours, minutes and seconds until Christmas Day; says Merry Christmas on the 25th. &style=pine or night for other colors.' },
  { id: 'xmas-giftdrop', name: 'Present drop', path: `${P}giftdrop.html`, width: 1920, height: 1080, description: 'Gift subs rain presents that pile up along the bottom (one per sub), subs drop a gift, cheers drop baubles, with a banner naming who did it.' },
  { id: 'xmas-lights', name: 'Christmas lights', path: `${P}lights.html`, width: 1920, height: 200, description: 'A string of glowing bulbs across the top of your stream that twinkle, and run a light chase on subs, gifts, cheers, follows and raids. &colors=warm or icy.' },
  { id: 'xmas-snow', name: 'Snowfall', path: `${P}snow.html?pile=1`, width: 1920, height: 1080, description: 'Soft falling snow over your whole stream with a drift along the bottom. &amount=light, heavy or blizzard · remove pile=1 to drop the drift.' },
  { id: 'xmas-list', name: 'Santa’s list', path: `${P}list.html`, width: 560, height: 840, description: 'An old scroll that sorts who’s chatting into Nice and Naughty (the same answer all day for each name). &nice=70 sets how many are nice.' },
  { id: 'xmas-starting', name: 'Scene · Starting soon', path: `${P}scene.html?scene=starting&minutes=5`, width: 1920, height: 1080, description: 'A full-screen snowy night with a tree, garland and countdown. Change minutes=5, or add &title= and &msg= to write your own.' },
  { id: 'xmas-brb', name: 'Scene · Be right back', path: `${P}scene.html?scene=brb`, width: 1920, height: 1080, description: 'The same winter scene for breaks. Add &minutes=5 for a countdown.' },
  { id: 'xmas-ending', name: 'Scene · Thanks for watching', path: `${P}scene.html?scene=ending`, width: 1920, height: 1080, description: 'The end-of-stream scene. Add &minutes=2 for a “Raiding in” countdown.' },
  { id: 'xmas-stinger-presents', name: 'Stinger · Present drop', path: `${P}stinger.html?style=presents`, file: 'xmas-presents.webm', cutMs: 1100, width: 1920, height: 1080, description: 'A crimson curtain falls with a shower of presents and baubles.' },
  { id: 'xmas-stinger-blizzard', name: 'Stinger · Blizzard', path: `${P}stinger.html?style=blizzard`, file: 'xmas-blizzard.webm', cutMs: 1100, width: 1920, height: 1080, description: 'A wall of snow sweeps across with big spinning snowflakes.' },
  { id: 'xmas-stinger-candy', name: 'Stinger · Candy cane', path: `${P}stinger.html?style=candy`, file: 'xmas-candy.webm', cutMs: 900, width: 1920, height: 1080, description: 'Candy-cane stripes slide through and a bauble pops in the middle.' },
  { id: 'xmas-stinger-ornament', name: 'Stinger · Ornament', path: `${P}stinger.html?style=ornament`, file: 'xmas-ornament.webm', cutMs: 950, width: 1920, height: 1080, description: 'A giant red bauble swings in and fills the screen.' },
].map((o) => ({ module: M, ...o }));
