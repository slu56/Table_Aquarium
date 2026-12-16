/*
 * 桌面鱼塘 - 鱼种与稀有度数据（主进程 / 渲染进程共用，UMD 写法）
 *
 * 概率规则：先按稀有度档位概率抽档位，再在档位内按 weight 加权抽具体鱼种。
 *   单种鱼的总概率 = 档位概率 × weight / 该档位 weight 之和
 *
 * look 字段说明（俯视角，程序化绘制，无需美术素材）：
 *   shape   身体轮廓：carp / slim / eel / round / disc / koi / long / shark / catfish / puffer / sturgeon / ray
 *   w       最大半宽 / 体长
 *   body    主色；back 背部深色；fin 鳍色；finA 鳍透明度
 *   tail    尾鳍：fork / fan / double / veil / lunate / round / shark / diamond / none / whip
 *   tailLen 尾鳍长度 / 体长；pec 胸鳍大小 / 体长；pecType: normal / veil / spiky / lobe / wing
 *   pattern 花纹数组：spots / patches / bands / stripe / head / scales / gradient / stars / circuit / rainbow / scutes / wavy
 *   extras  whiskers 胡须长度 / bill 吻剑 / hammer 锤头 / snout 尖吻 / antennae 触角 / mouth o 型嘴
 *   fx      glow 发光 / sparkle 闪光粒子 / rainbow 彩虹 / glitch 故障风
 *   swim    speed 速度倍率；mode: normal / dart / lazy / glide / jitter / bottom
 */
(function (root, factory) {
  const data = factory();
  if (typeof module === 'object' && module.exports) module.exports = data;
  else root.FishData = data;
})(typeof self !== 'undefined' ? self : this, function () {
  // prob：抽一次抽到这个稀有度的概率；sell：卖掉换多少金币（底价）
  const TIERS = [
    { id: 'common',    name: '普通', color: '#98a6ae', prob: 0.52,  sell: 1  },
    { id: 'uncommon',  name: '优良', color: '#45c46b', prob: 0.28,  sell: 2  },
    { id: 'rare',      name: '稀有', color: '#3d9cf0', prob: 0.13,  sell: 3  },
    { id: 'epic',      name: '史诗', color: '#a35cf0', prob: 0.05,  sell: 6  },
    { id: 'legendary', name: '传说', color: '#f5a524', prob: 0.016, sell: 15 },
    { id: 'mythic',    name: '神话', color: '#ff4f7b', prob: 0.004, sell: 40 },
  ];

  // 闪光（异色）个体概率
  const SHINY_RATE = 1 / 80;
  // 保底：连续 N 抽没有出史诗及以上，第 N 抽必出史诗及以上
  const PITY_EPIC = 40;
  // 金币经济：AI 每干活 COIN_SECONDS 秒得 1 枚金币；用金币钓鱼：
  //   普通鱼饵：钓一竿 DRAW_COST 枚；十连竿 TEN_COST 枚且必出稀有及以上
  //   高级鱼饵：钓一竿 PREMIUM_COST 枚，只会钓到稀有及以上，史诗以上的概率高得多
  const COIN_SECONDS = 300;
  const DRAW_COST = 3;
  const TEN_COST = 30;
  const TEN_MIN_TIER = 'rare';
  const PREMIUM_COST = 10;
  const PREMIUM_PROBS = { rare: 0.70, epic: 0.22, legendary: 0.065, mythic: 0.015 };
  const SHINY_SELL = 3;

  const S = (id, name, tier, weight, size, desc, look, swim) =>
    ({ id, name, tier, weight, size, desc, look, swim: Object.assign({ speed: 1, mode: 'normal' }, swim || {}) });

  const SPECIES = [
    // ───────────── 普通 ─────────────
    S('crucian', '鲫鱼', 'common', 12, [6, 25],
      '池塘里最常见的老朋友。AI 每写一行代码，它就吐一个泡泡。',
      { shape: 'carp', w: 0.14, body: '#8b8d64', back: '#4f5a3c', fin: '#a39a6e', tail: 'fork',
        pattern: [{ type: 'scales', color: '#e8e2b8', alpha: 0.22 }] }),
    S('grass_carp', '草鱼', 'common', 10, [20, 80],
      '吃草长大的实在鱼，干活和摸鱼都很稳定。',
      { shape: 'slim', w: 0.115, body: '#7d7a52', back: '#46472b', fin: '#8e8558', tail: 'fork',
        pattern: [{ type: 'scales', color: '#d9d2a0', alpha: 0.2 }] }),
    S('silver_carp', '鲢鱼', 'common', 9, [20, 70],
      '银光闪闪，一受惊就会跳起来——像极了听到老板脚步声的你。',
      { shape: 'carp', w: 0.13, body: '#b9c2c7', back: '#6f7c86', fin: '#a3adb2', tail: 'fork',
        pattern: [{ type: 'scales', color: '#ffffff', alpha: 0.3 }] }, { mode: 'dart', speed: 1.1 }),
    S('topmouth', '麦穗鱼', 'common', 10, [4, 10],
      '小小一条，最喜欢躲在角落里成群摸鱼。',
      { shape: 'slim', w: 0.1, body: '#a89f7c', back: '#5e5640', fin: '#b3a985', tail: 'fan', tailLen: 0.2,
        pattern: [{ type: 'spots', color: '#3e3828', n: 10, r: [0.12, 0.2], alpha: 0.7 }] }, { speed: 1.2 }),
    S('loach', '泥鳅', 'common', 9, [8, 20],
      '滑不溜手。每次需求变更，它总能第一个溜走。',
      { shape: 'eel', w: 0.06, body: '#7a6a4a', back: '#4b3f2a', fin: '#8a7a58', tail: 'round', tailLen: 0.12, pec: 0.06,
        pattern: [{ type: 'spots', color: '#2f2618', n: 16, r: [0.18, 0.32], alpha: 0.6 }],
        extras: { whiskers: 0.12 } }, { mode: 'bottom', speed: 0.8 }),
    S('sharpbelly', '白条', 'common', 9, [6, 18],
      '水面上一闪而过的银条子，快到截图都截不到。',
      { shape: 'slim', w: 0.09, body: '#c8d0d4', back: '#7d8a90', fin: '#b0babf', tail: 'fork',
        pattern: [{ type: 'stripe', color: '#ffffff', t: 0, width: 0.25, s: [0.1, 0.85], alpha: 0.35 }] },
      { mode: 'dart', speed: 1.5 }),
    S('tilapia', '罗非鱼', 'common', 8, [10, 35],
      '适应力 MAX，什么项目都能活下来。',
      { shape: 'carp', w: 0.16, body: '#7c8686', back: '#4d5658', fin: '#9a6f6f', tail: 'fan',
        pattern: [{ type: 'bands', color: '#3c4446', at: [[0.25, 0.32], [0.45, 0.52], [0.65, 0.72]], alpha: 0.35 }] }),
    S('bitterling', '鳑鲏', 'common', 7, [4, 9],
      '把卵产在河蚌里的小机灵鬼，身上带着一抹梦幻的粉蓝。',
      { shape: 'carp', w: 0.17, body: '#b7aecd', back: '#6c6585', fin: '#ff8fa8', tail: 'fork', tailLen: 0.22,
        pattern: [{ type: 'stripe', color: '#5ec8e6', t: 0, width: 0.35, s: [0.45, 0.95], alpha: 0.85 }] }, { speed: 1.2 }),
    S('red_carp', '红鲤鱼', 'common', 7, [15, 60],
      '跳过龙门之前，大家都只是一条红鲤鱼。',
      { shape: 'carp', w: 0.14, body: '#d9572b', back: '#a63a1c', fin: '#ee8448', tail: 'fork',
        pattern: [{ type: 'scales', color: '#ffc29a', alpha: 0.3 }], extras: { whiskers: 0.05 } }),
    S('medaka', '青鳉', 'common', 7, [2, 4],
      '池塘里最小的成员，小到 AI 都懒得给它写注释。',
      { shape: 'slim', w: 0.1, body: '#e8dca0', back: '#a99e66', fin: '#f2e8b8', tail: 'fan', tailLen: 0.22 }, { speed: 1.25 }),
    S('yellow_catfish', '黄颡鱼', 'common', 6, [10, 30],
      '俗称"黄辣丁"，被抓住时会嘎嘎抗议，像周五下午被拉进会议的你。',
      { shape: 'slim', w: 0.12, body: '#c9a23a', back: '#6e5418', fin: '#b8922e', tail: 'fork',
        pattern: [{ type: 'patches', colors: ['#4a3a12'], n: 4, r: [0.5, 0.8], alpha: 0.85 }],
        extras: { whiskers: 0.16 } }, { mode: 'bottom' }),
    S('bream', '鳊鱼', 'common', 6, [15, 45],
      '扁扁的身子，刚好能塞进代码的缝隙里。',
      { shape: 'disc', w: 0.16, body: '#aab0a6', back: '#626b60', fin: '#9aa096', tail: 'fork',
        pattern: [{ type: 'scales', color: '#ffffff', alpha: 0.25 }] }),

    // ───────────── 优良 ─────────────
    S('oranda', '红帽子金鱼', 'uncommon', 8, [6, 18],
      '白身红顶，头顶一团"肉瘤"——据说里面装满了需求文档。',
      { shape: 'round', w: 0.21, body: '#f4f1ea', back: '#dcd6ca', fin: '#ffffff', finA: 0.6, tail: 'double', tailLen: 0.42,
        pattern: [{ type: 'head', color: '#e0301e', s: 0.24 }] }, { speed: 0.7 }),
    S('ryukin', '琉金', 'uncommon', 8, [6, 16],
      '圆滚滚的橙色小胖子，摆尾像在跳舞。',
      { shape: 'round', w: 0.23, body: '#f28a1e', back: '#d66a10', fin: '#ffb060', finA: 0.7, tail: 'double', tailLen: 0.45,
        pattern: [{ type: 'patches', colors: ['#fff4e6'], n: 2, r: [0.4, 0.7], alpha: 0.9 }] }, { speed: 0.7 }),
    S('guppy', '孔雀鱼', 'uncommon', 9, [3, 6],
      '尾巴比身子还花哨，池塘里的时尚博主。',
      { shape: 'slim', w: 0.1, body: '#c9c4a8', back: '#8a8468', fin: '#ff7a45', finA: 0.85, tail: 'veil', tailLen: 0.55,
        tailPattern: { spots: '#3a6bff' } }, { speed: 1.2 }),
    S('zebrafish', '斑马鱼', 'uncommon', 9, [3, 5],
      '实验室常客，见过的 bug 比你还多。',
      { shape: 'slim', w: 0.09, body: '#efe6c0', back: '#b8ad80', fin: '#d8cfa8', tail: 'fork',
        pattern: [
          { type: 'stripe', color: '#2d4fa8', t: -0.55, width: 0.22, s: [0.15, 1] },
          { type: 'stripe', color: '#2d4fa8', t: 0, width: 0.22, s: [0.15, 1] },
          { type: 'stripe', color: '#2d4fa8', t: 0.55, width: 0.22, s: [0.15, 1] }] }, { speed: 1.4, mode: 'dart' }),
    S('mandarin', '鳜鱼', 'uncommon', 6, [20, 50],
      '"桃花流水鳜鱼肥"。身上的花纹是它的迷彩工服。',
      { shape: 'carp', w: 0.15, body: '#b59a5e', back: '#6e5a2c', fin: '#a88a50', tail: 'fan', pecType: 'spiky',
        pattern: [
          { type: 'patches', colors: ['#5a4520'], n: 5, r: [0.35, 0.6], alpha: 0.7 },
          { type: 'spots', color: '#2e2410', n: 14, r: [0.08, 0.16], alpha: 0.8 }] }),
    S('snakehead', '黑鱼', 'uncommon', 6, [25, 80],
      '池塘霸主候选人，脾气暴躁，专治各种不服。',
      { shape: 'long', w: 0.1, body: '#3d3f33', back: '#22241c', fin: '#45473a', tail: 'round',
        pattern: [{ type: 'patches', colors: ['#121309'], n: 6, r: [0.45, 0.7], alpha: 0.85 }] }),
    S('swamp_eel', '黄鳝', 'uncommon', 6, [25, 60],
      '没有鳍也能游得飞快，"无框架开发"的代表人物。',
      { shape: 'eel', w: 0.05, body: '#a8812f', back: '#5c4416', fin: '#a8812f', tail: 'none', pec: 0,
        pattern: [{ type: 'spots', color: '#3a2a0e', n: 22, r: [0.15, 0.3], alpha: 0.7 }] }, { mode: 'bottom' }),
    S('catfish', '鲶鱼', 'uncommon', 6, [20, 90],
      '大嘴巴长胡子，白天睡觉，夜里加班。',
      { shape: 'catfish', w: 0.13, body: '#4c4a3e', back: '#2e2c24', fin: '#5a5848', tail: 'round',
        pattern: [{ type: 'spots', color: '#6a6754', n: 10, r: [0.12, 0.25], alpha: 0.6 }],
        extras: { whiskers: 0.38 } }, { mode: 'bottom', speed: 0.7 }),
    S('tiger_barb', '虎皮鱼', 'uncommon', 7, [4, 7],
      '四道黑纹的小老虎，爱咬别人的鳍，池塘里的杠精。',
      { shape: 'disc', w: 0.18, body: '#e8b23a', back: '#b07a1a', fin: '#ff3b1f', tail: 'fork',
        pattern: [{ type: 'bands', color: '#111111', at: [[0.06, 0.13], [0.3, 0.38], [0.54, 0.62], [0.82, 0.88]], alpha: 0.95 }] },
      { speed: 1.3, mode: 'dart' }),
    S('neon_tetra', '红绿灯', 'uncommon', 7, [2, 4],
      '自带霓虹灯条的 RGB 信仰者。',
      { shape: 'slim', w: 0.1, body: '#c9d6dd', back: '#7a8a96', fin: '#e8f0f4', finA: 0.5, tail: 'fork',
        pattern: [
          { type: 'gradient', colors: ['#c9d6dd', '#c9d6dd', '#ff2a3a', '#ff2a3a'], stops: [0, 0.45, 0.6, 1], alpha: 0.9 },
          { type: 'stripe', color: '#27c8ff', t: -0.5, width: 0.3, s: [0.05, 0.75] },
          { type: 'stripe', color: '#27c8ff', t: 0.5, width: 0.3, s: [0.05, 0.75] }],
        fx: { glow: '#27c8ff', glowSize: 4 } }, { speed: 1.3 }),
    S('bug_fish', 'Bug 鱼', 'uncommon', 5, [3, 9],
      '每次 AI 改完代码都会顺手捞上来一条。抓不完，根本抓不完。',
      { shape: 'round', w: 0.2, body: '#7fbf3a', back: '#4f8a1c', fin: '#9ad65a', tail: 'fan', tailLen: 0.18,
        pattern: [{ type: 'spots', color: '#14200c', n: 7, r: [0.2, 0.35], alpha: 0.9 }],
        extras: { antennae: 0.35 } }, { mode: 'jitter', speed: 1.1 }),

    // ───────────── 稀有 ─────────────
    S('kohaku', '红白锦鲤', 'rare', 10, [25, 70],
      '锦鲤御三家之首。雪白底色上的朱红斑块，每一条都独一无二。',
      { shape: 'koi', w: 0.13, body: '#f7f3ec', back: '#ebe5d8', fin: '#ffffff', finA: 0.55, tail: 'fan', tailLen: 0.3, pec: 0.17,
        pattern: [{ type: 'patches', colors: ['#e0341f'], n: 3, r: [0.7, 1.1], alpha: 0.95 }],
        extras: { whiskers: 0.05 } }, { speed: 0.8 }),
    S('sanke', '大正三色', 'rare', 8, [25, 70],
      '红白之上点缀墨色，雅致得像一段写满注释的代码。',
      { shape: 'koi', w: 0.13, body: '#f7f3ec', back: '#ebe5d8', fin: '#ffffff', finA: 0.55, tail: 'fan', tailLen: 0.3, pec: 0.17,
        pattern: [
          { type: 'patches', colors: ['#e0341f'], n: 3, r: [0.6, 1.0], alpha: 0.95 },
          { type: 'patches', colors: ['#161616'], n: 4, r: [0.22, 0.4], alpha: 0.95 }],
        extras: { whiskers: 0.05 } }, { speed: 0.8 }),
    S('betta', '斗鱼', 'rare', 9, [5, 7],
      '飘逸的长鳍是它的战袍。别让两条斗鱼见面，就像别让两个产品经理开同一个会。',
      { shape: 'slim', w: 0.125, body: '#1b3fb0', back: '#0e2370', fin: '#2b6bff', fin2: '#d0204a', finA: 0.8,
        tail: 'veil', tailLen: 0.6, pec: 0.2, pecType: 'veil' }, { speed: 0.75 }),
    S('discus', '七彩神仙', 'rare', 7, [12, 20],
      '热带鱼之王，身上的波纹像一张精致的 UI 稿。',
      { shape: 'disc', w: 0.27, body: '#e85b2a', back: '#c03e1a', fin: '#e85b2a', tail: 'fan', tailLen: 0.16,
        pattern: [{ type: 'wavy', color: '#3fa6ff', n: 5, alpha: 0.85 }] }, { speed: 0.8 }),
    S('blood_parrot', '血鹦鹉', 'rare', 8, [10, 20],
      '天生一张"O"型嘴，永远一副"这代码居然能跑？"的惊讶表情。',
      { shape: 'round', w: 0.26, body: '#ff5a2a', back: '#e0401a', fin: '#ff7a40', tail: 'fan', tailLen: 0.2,
        extras: { mouth: true } }, { speed: 0.85 }),
    S('puffer', '河豚', 'rare', 8, [8, 25],
      '一戳就鼓成球。不信你点它一下试试？',
      { shape: 'puffer', w: 0.24, body: '#d8c48a', back: '#8a7a40', fin: '#e0d0a0', tail: 'fan', tailLen: 0.16, pec: 0.1,
        pattern: [{ type: 'spots', color: '#3a3020', n: 18, r: [0.08, 0.14], alpha: 0.85 }],
        extras: { puff: true } }, { speed: 0.7 }),
    S('clownfish', '小丑鱼', 'rare', 8, [6, 11],
      '橙底白纹，自带喜剧效果。在海葵里摸鱼的专家。',
      { shape: 'carp', w: 0.17, body: '#ff7a1a', back: '#e05a00', fin: '#ff8a2a', finEdge: '#111111', tail: 'fan', tailLen: 0.2,
        pattern: [{ type: 'bands', color: '#ffffff', edge: '#111111', at: [[0.12, 0.22], [0.44, 0.56], [0.84, 0.92]], alpha: 1 }] }),
    S('blue_tang', '蓝吊', 'rare', 7, [15, 30],
      '宝蓝色身体配柠檬黄尾巴。记性好不好不知道，颜值是真的在线。',
      { shape: 'disc', w: 0.2, body: '#1f5fe0', back: '#0f3aa0', fin: '#1f5fe0', tail: 'fan', tailColor: '#ffd21f', tailLen: 0.22,
        pattern: [{ type: 'stripe', color: '#0a1a40', t: 0, width: 0.55, s: [0.2, 0.8], alpha: 0.85 }] }),
    S('salted_fish', '咸鱼', 'rare', 7, [20, 40],
      '翻身失败的咸鱼，主打一个躺平。它不是不游，它是在思考。',
      { shape: 'carp', w: 0.13, body: '#d8cfb8', back: '#b8ac90', fin: '#c8bea6', tail: 'fork',
        pattern: [{ type: 'spots', color: '#a89a78', n: 8, r: [0.1, 0.2], alpha: 0.5 }],
        extras: { deadEyes: true } }, { mode: 'lazy', speed: 0.2 }),
    S('silver_arowana', '银龙鱼', 'rare', 6, [40, 90],
      '银甲战龙，下颌两根短须，游起来像一把出鞘的剑。',
      { shape: 'long', w: 0.09, body: '#dfe6ea', back: '#8e9ca4', fin: '#c7d2d8', tail: 'round', tailLen: 0.22,
        pattern: [{ type: 'scales', color: '#ffffff', alpha: 0.55, big: true }], extras: { whiskers: 0.08 } }, { mode: 'glide' }),

    // ───────────── 史诗 ─────────────
    S('showa', '昭和三色', 'epic', 8, [30, 80],
      '墨底之上红白交错，锦鲤中的"重构大师"。',
      { shape: 'koi', w: 0.13, body: '#1c1c1e', back: '#0e0e10', fin: '#2a2a2e', finA: 0.7, tail: 'fan', tailLen: 0.3, pec: 0.17,
        pattern: [
          { type: 'patches', colors: ['#d8321e'], n: 3, r: [0.6, 0.95], alpha: 0.95 },
          { type: 'patches', colors: ['#f3efe6'], n: 2, r: [0.5, 0.8], alpha: 0.95 }],
        extras: { whiskers: 0.05 } }, { speed: 0.8 }),
    S('rainbow_trout', '虹鳟', 'epic', 8, [30, 70],
      '体侧一道彩虹，雨过天晴时最常见——就像 CI 终于变绿。',
      { shape: 'slim', w: 0.11, body: '#8a9a7a', back: '#4e5c3e', fin: '#9aa88a', tail: 'fork',
        pattern: [
          { type: 'stripe', color: '#ff6f8f', t: -0.72, width: 0.35, s: [0.1, 0.95] },
          { type: 'stripe', color: '#ff6f8f', t: 0.72, width: 0.35, s: [0.1, 0.95] },
          { type: 'spots', color: '#1a1a14', n: 30, r: [0.06, 0.11], alpha: 0.85 }] }),
    S('sturgeon', '中华鲟', 'epic', 7, [80, 300],
      '水中大熊猫，比恐龙还古老。能钓到它，说明你的 AI 已经连续干了很久很久。',
      { shape: 'sturgeon', w: 0.09, body: '#6f7f8a', back: '#45535c', fin: '#7d8c96', tail: 'shark',
        pattern: [{ type: 'scutes', color: '#d8dee2' }], extras: { snout: 0.12, whiskers: 0.04 } },
      { speed: 0.7, mode: 'glide' }),
    S('manta', '蝠鲼', 'epic', 7, [100, 400],
      '"海中魔鬼"其实很温柔，扇动双翼滑翔，是池塘里的空中芭蕾。',
      { shape: 'ray', w: 1.0, body: '#2a3442', back: '#18202a', fin: '#2a3442', edge: '#dfe7ee', tail: 'whip' },
      { speed: 0.7, mode: 'glide' }),
    S('lionfish', '狮子鱼', 'epic', 6, [20, 35],
      '浑身是刺的华丽杀手，Code Review 时最好别惹它。',
      { shape: 'carp', w: 0.15, body: '#f2e6d8', back: '#d8c2ac', fin: '#d86a4a', finA: 0.85, tail: 'fan', pec: 0.32, pecType: 'spiky',
        pattern: [{ type: 'bands', color: '#b8361e', at: [[0.05, 0.1], [0.16, 0.22], [0.28, 0.33], [0.39, 0.45], [0.51, 0.56], [0.62, 0.68], [0.74, 0.79], [0.85, 0.9]], alpha: 0.9 }] },
      { speed: 0.6 }),
    S('hammerhead', '双髻鲨（幼）', 'epic', 5, [60, 120],
      '脑袋长成锤子的小鲨鱼，专门负责"敲定"需求。',
      { shape: 'shark', w: 0.1, body: '#7f8c96', back: '#56636c', fin: '#7f8c96', tail: 'shark', tailLen: 0.3, pec: 0.2, pecType: 'wing',
        extras: { hammer: true } }, { speed: 1.1, mode: 'glide' }),
    S('swordfish', '剑鱼', 'epic', 5, [80, 250],
      '池塘里速度最快的家伙，一剑劈开所有 deadline。',
      { shape: 'shark', w: 0.11, body: '#5579b4', back: '#2c4573', fin: '#4a6aa0', tail: 'lunate', tailLen: 0.3, pec: 0.16, pecType: 'wing',
        extras: { bill: 0.45 } }, { speed: 1.6, mode: 'dart' }),

    // ───────────── 传说 ─────────────
    S('golden_arowana', '金龙鱼', 'legendary', 10, [50, 90],
      '传说中的过背金龙，鳞片如同金箔。据说养了它，季度绩效会自己变好。',
      { shape: 'long', w: 0.09, body: '#f0b429', back: '#b8780a', fin: '#e8a020', tail: 'round', tailLen: 0.24,
        pattern: [{ type: 'scales', color: '#fff1a8', alpha: 0.75, big: true }], extras: { whiskers: 0.1 },
        fx: { glow: '#ffcf40', sparkle: '#fff3b0' } }, { mode: 'glide' }),
    S('golden_koi', '黄金锦鲤', 'legendary', 9, [40, 90],
      '通体金光的山吹黄金。转发这条鱼，下次 PR 一次过。',
      { shape: 'koi', w: 0.13, body: '#ffd23a', back: '#f0b000', fin: '#ffe070', finA: 0.7, tail: 'fan', tailLen: 0.3, pec: 0.17,
        pattern: [{ type: 'scales', color: '#fff8c0', alpha: 0.6 }], extras: { whiskers: 0.05 },
        fx: { glow: '#ffd23a', sparkle: '#fffbe0' } }, { speed: 0.8 }),
    S('butterfly_koi', '月光蝴蝶鲤', 'legendary', 8, [40, 90],
      '长鳍如月下薄纱，只在深夜 AI 加班时出没。',
      { shape: 'koi', w: 0.12, body: '#eef4ff', back: '#cfdcf2', fin: '#e8f0ff', finA: 0.45, tail: 'veil', tailLen: 0.7, pec: 0.26, pecType: 'veil',
        pattern: [{ type: 'patches', colors: ['#9bb8ff'], n: 3, r: [0.4, 0.7], alpha: 0.55 }], extras: { whiskers: 0.05 },
        fx: { glow: '#bcd4ff', sparkle: '#ffffff' } }, { speed: 0.7 }),
    S('coelacanth', '腔棘鱼', 'legendary', 6, [100, 200],
      '活了四亿年的"活化石"，比任何遗留代码都古老，却依然在稳定运行。',
      { shape: 'carp', w: 0.14, body: '#2c4a78', back: '#1a2e50', fin: '#35588c', tail: 'diamond', tailLen: 0.25, pec: 0.16, pecType: 'lobe',
        pattern: [{ type: 'spots', color: '#e8f0ff', n: 20, r: [0.1, 0.22], alpha: 0.85 }],
        fx: { glow: '#6fa8ff', glowSize: 10 } }, { speed: 0.6, mode: 'glide' }),

    // ───────────── 神话 ─────────────
    S('kun', '鲲', 'mythic', 4, [1000, 9999],
      '北冥有鱼，其名为鲲。鲲之大，不知其几千里也。——只有 AI 不眠不休，你才可能遇见它。',
      { shape: 'long', w: 0.13, body: '#141a3a', back: '#0a0d20', fin: '#3a2f7a', finA: 0.7, tail: 'veil', tailLen: 0.45, pec: 0.22, pecType: 'veil',
        pattern: [{ type: 'stars' }], fx: { glow: '#7a5cff', glowSize: 18, sparkle: '#c8b8ff' }, displayPx: 110 },
      { speed: 0.5, mode: 'glide' }),
    S('rainbow_koi', '九色锦鲤', 'mythic', 3, [50, 100],
      '集九色于一身的锦鲤之神。见者好运连连，摸鱼永不被抓。',
      { shape: 'koi', w: 0.13, body: '#ffffff', back: '#eeeeee', fin: '#ffffff', finA: 0.6, tail: 'veil', tailLen: 0.5, pec: 0.2, pecType: 'veil',
        pattern: [{ type: 'rainbow' }], extras: { whiskers: 0.05 },
        fx: { rainbow: true, glow: '#ffffff', glowSize: 14, sparkle: '#ffffff' } }, { speed: 0.8 }),
    S('cyber_fish', '赛博灵鱼', 'mythic', 3, [10, 30],
      '由 Token 凝成的数据之鱼，鳞片上流淌着代码。它也许是 AI 自己偷偷养的。',
      { shape: 'slim', w: 0.12, body: '#06121e', back: '#020810', fin: '#2af5ff', finA: 0.55, tail: 'lunate', tailLen: 0.3, pec: 0.16,
        pattern: [{ type: 'circuit', color: '#2af5ff' }], fx: { glow: '#2af5ff', glowSize: 12, glitch: true } },
      { speed: 1.2, mode: 'dart' }),
  ];

  const TIER_MAP = Object.fromEntries(TIERS.map((t, i) => [t.id, Object.assign({ rank: i }, t)]));
  const SPECIES_MAP = Object.fromEntries(SPECIES.map((s) => [s.id, s]));

  // 预计算每种鱼的总概率
  for (const tier of TIERS) {
    const list = SPECIES.filter((s) => s.tier === tier.id);
    const sum = list.reduce((a, s) => a + s.weight, 0);
    for (const s of list) s.prob = tier.prob * s.weight / sum;
  }

  function tierRank(id) { return TIER_MAP[id] ? TIER_MAP[id].rank : 0; }

  /**
   * 抽一条鱼
   * @param {() => number} rng 返回 [0,1) 的随机数
   * @param {{ sinceEpic?: number }} pity 保底计数
   * @param {string} [minTier] 至少这个稀有度（十连保底用）
   * @param {Object<string, number>} [probs] 换一套档位概率（高级鱼饵用），没写的档位概率为 0
   */
  function rollFish(rng, pity, minTier, probs) {
    rng = rng || Math.random;
    const forceEpic = pity && pity.sinceEpic >= PITY_EPIC - 1;
    const floor = Math.max(forceEpic ? tierRank('epic') : 0, minTier ? tierRank(minTier) : 0);
    const p = (t) => (probs ? probs[t.id] || 0 : t.prob);
    const pool = TIERS.filter((t) => tierRank(t.id) >= floor && p(t) > 0);
    const total = pool.reduce((a, t) => a + p(t), 0);
    let r = rng() * total;
    let tier = pool[pool.length - 1];
    for (const t of pool) { if ((r -= p(t)) < 0) { tier = t; break; } }

    const list = SPECIES.filter((s) => s.tier === tier.id);
    const wsum = list.reduce((a, s) => a + s.weight, 0);
    let w = rng() * wsum;
    let species = list[list.length - 1];
    for (const s of list) { if ((w -= s.weight) < 0) { species = s; break; } }

    // 尺寸偏向小号，大个体更难得
    const [min, max] = species.size;
    const size = Math.round((min + (max - min) * Math.pow(rng(), 2.2)) * 10) / 10;
    const shiny = rng() < SHINY_RATE;
    const seed = Math.floor(rng() * 2 ** 31);
    return { speciesId: species.id, tier: tier.id, size, shiny, seed, pity: !!forceEpic };
  }

  // 体重估算：W(g) = k × 体长³，k 按体型（细长的鱼轻、圆滚滚的鱼重）
  const DENSITY = { eel: 0.004, slim: 0.009, long: 0.008, shark: 0.01, sturgeon: 0.008, carp: 0.014, koi: 0.013, catfish: 0.011, round: 0.025, disc: 0.02, puffer: 0.03, ray: 0.012 };
  function weightOf(species, sizeCm) {
    return (DENSITY[species.look.shape] || 0.013) * Math.pow(sizeCm, 3);
  }
  function formatWeight(g) {
    if (g < 1000) return `${Math.max(1, Math.round(g))} g`;
    if (g < 1e6) return `${(g / 1000).toFixed(g < 1e4 ? 1 : 0)} kg`;
    return `${(g / 1e6).toFixed(1)} 吨`;
  }
  /** 钓起这条鱼需要拉几下：越重、越稀有越难拉 */
  function reelClicks(species, sizeCm) {
    const w = weightOf(species, sizeCm);
    return Math.max(4, Math.min(22, Math.round(3 + 2.5 * Math.log10(1 + w) + tierRank(species.tier) * 0.6)));
  }

  /** 卖掉能换多少金币：按稀有度定底价，个头越大越值钱（最多 +50%），闪光 ×3 */
  function coinValue(species, sizeCm, shiny) {
    const [min, max] = species.size;
    const p = Math.max(0, Math.min(1, (sizeCm - min) / Math.max(1e-6, max - min)));
    const base = (TIER_MAP[species.tier] || TIERS[0]).sell;
    return Math.max(1, Math.round(base * (1 + 0.5 * p) * (shiny ? SHINY_SELL : 1)));
  }

  /** 尺寸评级：前 10% 为"巨物" */
  function sizeGrade(species, size) {
    const [min, max] = species.size;
    const p = (size - min) / Math.max(1e-6, max - min);
    if (p >= 0.9) return '巨物';
    if (p >= 0.6) return '大个';
    return '';
  }

  return {
    TIERS, TIER_MAP, SPECIES, SPECIES_MAP, SHINY_RATE, SHINY_SELL, PITY_EPIC,
    COIN_SECONDS, DRAW_COST, TEN_COST, TEN_MIN_TIER, PREMIUM_COST, PREMIUM_PROBS,
    rollFish, tierRank, sizeGrade, weightOf, formatWeight, reelClicks, coinValue,
  };
});
