// 预设世界观角色卡（L0）：内置可即点即用的世界观 + 固定属性模板（不依赖 LLM 生成）。
// 供房主一键应用：世界观文本 + 属性维度 + 购点预算一次就位，缩短开房到可玩流程。
// 属性维度需满足 validateAttributeTemplate 约束：3..8 维、min 1..10、max<=40、cost linear、points 10..1000。

export const PRESET_WORLDVIEWS = [
  {
    id: 'prism-tavern',
    name: '棱镜酒馆 · 边境小镇',
    desc: '奇幻跑团（D&D 六维购点）',
    card: {
      spec: 'chara_card_v2',
      data: {
        name: '棱镜酒馆 · 边境小镇',
        scenario:
          '边境小镇「灰石镇」的棱镜酒馆，各色冒险者在此歇脚。传闻地窖深处藏着一面会说话的棱镜，' +
          '它低语着关于「裂隙」的秘密——裂隙每夜在镇外荒地睁开，吐出不属于此世的造物。',
        system_prompt:
          '你是一位第三人称全知叙述者（GM）。你裁决行动、推进事件，只描述可感知的结果，不替玩家做决定、不替玩家说话。' +
          '判定时给出 DC 与合理难度；冲突结果要连贯、可归因，避免机械成功或凭空反转。' +
          '叙述要详细、生动、主动推进故事：按世界观与当前区域风格描写环境、氛围、感官细节；' +
          '每次叙述要有实质推进（事件、发现、变化、互动、伏笔），避免空泛、重复、一句话带过。',
        goal: '调查棱镜与裂隙的关联，决定是否/如何封闭裂隙，并承担选择带来的后果。',
      },
      // 房间级世界书（>=12 条、分类齐全、分层：public/known/secret；GM 私藏只房主可见）
      worldbook: [
        {
          id: 'wb_prism_basic', category: '总纲', constant: true, priority: 9999, layer: 'public',
          keys: ['棱镜酒馆', '灰石镇', '裂隙'],
          content: '边陲小镇灰石镇，棱镜酒馆是各色冒险者的歇脚处。传闻地窖深处藏着一面会说话的棱镜，低语着关于「裂隙」的秘密——裂隙每夜在镇外荒地睁开，吐出不属于此世的造物。',
        },
        {
          id: 'wb_prism_town', category: '区域', priority: 20, layer: 'public',
          keys: ['灰石镇', '镇子', '边境镇'],
          content: '灰石镇：集市广场（square）有铁匠铺与告示板；镇外荒地是裂隙出没处；镇北有废弃法师塔（传说藏封印阵图）。镇民多靠农垦与过路商队为生。',
        },
        {
          id: 'wb_prism_inn', category: '区域', priority: 18, layer: 'public',
          keys: ['棱镜酒馆', '酒馆'],
          content: '棱镜酒馆：大厅（hall）常客满座，老莫掌勺；地窖（cellar）通往密室（vault），会说话的棱镜就在深处；后巷（alley）直通集市。',
        },
        {
          id: 'wb_prism_factions', category: '势力', priority: 15, layer: 'public',
          keys: ['商会', '教会', '镇议会'],
          content: '三股势力角力：商会求财（想开采裂隙造物）、教会求封（想封印裂隙）、裂隙本身求开（低语蛊惑）。镇议会摇摆不定。',
        },
        {
          id: 'wb_prism_mo', category: 'npc', priority: 30, layer: 'public',
          keys: ['老莫', '酒保', '老酒保'],
          content: '老莫：棱镜酒馆老板，见惯三教九流，知无不言但有所保留。他亲眼见过裂隙初现那夜，镇外荒地睁开一道口子。',
        },
        {
          id: 'wb_prism_mara', category: 'npc', priority: 30, layer: 'known',
          keys: ['玛拉', '旅人', '斗篷女'],
          content: '玛拉：神秘旅人，常坐角落斗篷下，比镇民更早知晓裂隙。她握有一角残破地图，似指向镇北法师塔。',
        },
        {
          id: 'wb_prism_barton', category: 'npc', priority: 30, layer: 'public',
          keys: ['巴顿', '铁匠'],
          content: '巴顿：灰石镇铁匠，打造驱魔银器，对异世造物颇有研究。他断言造物怕银，且近日银料被神秘人大量买走。',
        },
        {
          id: 'wb_prism_prism', category: '物品', priority: 40, layer: 'secret',
          keys: ['棱镜', '镜子', '会说话的棱镜'],
          content: '地窖深处的会说话棱镜：来历不明，低语裂隙秘辛。借其之力可施法（棱镜之力），但每次使用都会让裂隙更活跃——代价在暗处累积。',
        },
        {
          id: 'wb_prism_silver', category: '物品', priority: 12, layer: 'public',
          keys: ['银器', '驱魔银', '银'],
          content: '驱魔银器：对异世造物有明显克制，但造价昂贵。巴顿打造，供不应求。',
        },
        {
          id: 'wb_prism_tear', category: '规则', priority: 25, layer: 'public',
          keys: ['裂隙', '裂缝', '异世'],
          content: '裂隙规则：每夜扩大、造物渐多；造物惧银、惧棱镜之力；靠近裂隙会听见低语，意志薄弱者易被蛊惑。',
        },
        {
          id: 'wb_prism_seal', category: '历史', priority: 45, layer: 'secret',
          keys: ['封印', '法师塔', '阵图'],
          content: '百年前法师以阵图封印裂隙，阵图现藏镇北废弃法师塔。教会欲寻回重封，商会欲毁阵图独占造物——真相与选择都压在阵图上。',
        },
        {
          id: 'wb_prism_legend', category: '历史', priority: 10, layer: 'known',
          keys: ['传说', '棱镜传说'],
          content: '传说棱镜是上古「望界者」遗物，能窥见裂隙彼端。谁掌控棱镜，谁就掌握裂隙的钥匙。',
        },
      ],
      // NPC 档案：story + memories（供叙事召回：剧情提及 NPC 即注入其记忆）
      npcs: [
        {
          name: '老莫', regionId: 'hall',
          story: '棱镜酒馆老板，见惯三教九流，知无不言但有所保留。',
          memories: [
            { category: '初见', text: '老莫一边擦杯子一边打量你，问你是来喝酒还是来打听裂隙的。', tags: ['老莫', '酒保', '打听', '裂隙'] },
            { category: '过往', text: '他压低声音：裂隙初现那夜，他亲眼看见镇外荒地睁开一道口子。', tags: ['裂隙', '初现', '老莫'] },
          ],
        },
        {
          name: '玛拉', regionId: 'hall',
          story: '神秘旅人，常坐角落斗篷下，似乎比镇民更早知晓裂隙。',
          memories: [
            { category: '初见', text: '玛拉抬眼看了你一下，斗篷下露出一角残破地图。', tags: ['玛拉', '地图', '旅人'] },
            { category: '过往', text: '她说过：裂隙不止一个，镇北法师塔下面还压着一个。', tags: ['法师塔', '裂隙', '玛拉'] },
          ],
        },
        {
          name: '巴顿', regionId: 'square',
          story: '灰石镇铁匠，打造驱魔银器，对异世造物颇有研究。',
          memories: [
            { category: '初见', text: '巴顿在砧前敲打银锭，抬头说：那些造物怕银，就是贵。', tags: ['巴顿', '银', '造物'] },
            { category: '过往', text: '他悄悄告诉你：最近铁匠铺的银料被神秘人大量买走。', tags: ['巴顿', '银料', '买走'] },
          ],
        },
      ],
      // 故事主线钩子：推进感与玩欲的核心
      storyline: '裂隙每夜扩大、异世造物渐多，棱镜低语指向镇北废弃法师塔（封印阵图所在）。三股势力角力：商会求财、教会求封、裂隙求开。调查棱镜与裂隙的关联，决定是否/如何封闭裂隙，并承担后果。',
    },
    regions: {
      hall: { id: 'hall', name: '棱镜酒馆·大厅', connectsTo: ['cellar', 'alley', 'square'], desc: '炉火噼啪，常客满座，老莫在吧台后擦拭杯子。' },
      cellar: { id: 'cellar', name: '酒馆地窖', connectsTo: ['hall', 'vault'], desc: '霉味与酒香交织，深处隐约有低语声传来。' },
      alley: { id: 'alley', name: '后巷', connectsTo: ['hall', 'square', 'vault'], desc: '湿冷的石板路，堆着木桶，通往集市与荒地。' },
      vault: { id: 'vault', name: '地下密室', connectsTo: ['cellar', 'alley'], desc: '尘封的石室，那面会说话的棱镜就在暗处。' },
      square: { id: 'square', name: '灰石镇集市', connectsTo: ['hall', 'alley'], desc: '铁匠铺锤声叮当，告示板贴着猎杀异世造物的悬赏。' },
    },
    startRegion: 'hall',
    attributes: [
      { id: 'str', label: '力量', min: 8, max: 15, cost: 'linear' },
      { id: 'dex', label: '敏捷', min: 8, max: 15, cost: 'linear' },
      { id: 'con', label: '体质', min: 8, max: 15, cost: 'linear' },
      { id: 'int', label: '智力', min: 8, max: 15, cost: 'linear' },
      { id: 'wis', label: '感知', min: 8, max: 15, cost: 'linear' },
      { id: 'cha', label: '魅力', min: 8, max: 15, cost: 'linear' },
    ],
    attributePoints: 27,
  },
  {
    id: 'azure-realm',
    name: '青冥仙域',
    desc: '仙侠（灵慧/剑心/丹火…六维）',
    card: {
      spec: 'chara_card_v2',
      data: {
        name: '青冥仙域',
        scenario:
          '灵气复苏，群雄并起。宗门林立、妖邪暗涌。一桩牵扯上古仙门的失踪案，把你卷入仙域暗流。',
        system_prompt:
          '你是一位严谨的说书人（GM）。你按仙侠世界观裁决行动、推进事件，只描述可感知的结果。' +
          '涉及斗法/探察/炼丹等冲突时给出 DC，结果连贯可归因，不替玩家做决定。',
        goal: '查明失踪案背后真相，在宗门博弈中自处，并守住本心。',
      },
      worldbook: [
        { id: 'wb_azure_g', category: '总纲', keys: ['青冥', '仙域', '失踪'], content: '灵气复苏之世，宗门林立、妖邪暗涌。一桩牵扯上古仙门的失踪案，把各方势力卷入暗流。修行者以灵慧驭天地之力，剑修、丹修、符修各擅一途。', constant: true, priority: 9999, layer: 'public' },
        { id: 'wb_azure_sect', category: '区域', keys: ['太清', '山门', '宗门'], content: '太清剑宗：正道魁首，坐拥三十六峰，剑修辈出。山门云海翻涌，主峰藏有通往上古仙门的禁地。', priority: 30, layer: 'public' },
        { id: 'wb_azure_market', category: '区域', keys: ['坊市', '集市'], content: '青冥坊市：散修云集之地，灵石、法器、丹药、消息皆可交易，鱼龙混杂，暗探出没。', priority: 20, layer: 'public' },
        { id: 'wb_azure_forbidden', category: '区域', keys: ['后山', '禁地', '深渊'], content: '宗门后山禁地：封印着上古仙门的裂隙，灵气紊乱、妖物潜行，失踪案的最新线索指向此处。', priority: 40, layer: 'known' },
        { id: 'wb_azure_f1', category: '势力', keys: ['太清', '剑宗', '正道'], content: '太清剑宗欲封锁裂隙、维护正道体面，却对失踪弟子讳莫如深。', priority: 15, layer: 'public' },
        { id: 'wb_azure_f2', category: '势力', keys: ['魔门', '合欢', '妖'], content: '魔道诸门觊觎仙门遗泽，暗中渗入坊市，蛊惑弟子开启裂隙以求力量。', priority: 12, layer: 'known' },
        { id: 'wb_azure_n1', category: 'npc', keys: ['云清', '长老', '掌门'], content: '云清长老：太清剑宗执事，表面慈和、言语谨慎，深知禁地封印之秘却守口如瓶。', priority: 30, layer: 'public' },
        { id: 'wb_azure_n2', category: 'npc', keys: ['苏婉', '师姐', '失踪者'], content: '苏婉：失踪的天资弟子，云清关门弟子，留下一枚带血的传讯玉简，是案件关键。', priority: 35, layer: 'public' },
        { id: 'wb_azure_n3', category: 'npc', keys: ['血衣', '客', '散修'], content: '血衣客：坊市神秘散修，消息灵通、唯利是图，手中或握有禁地出入的路子。', priority: 28, layer: 'known' },
        { id: 'wb_azure_item', category: '物品', keys: ['玉简', '传讯', '符'], content: '传讯玉简：修士记录与通讯之器。苏婉遗简以神识封锁，需灵慧或神识足够方能读取。', priority: 25, layer: 'public' },
        { id: 'wb_azure_realm', category: '规则', keys: ['境界', '练气', '筑基', '金丹', '元婴', '化神'], content: '修行境界：练气→筑基→金丹→元婴→化神→渡劫。每破一境，寿元、神识、御法之威皆跃升一层；禁地裂隙之力能助人速成，亦会侵蚀道心。', priority: 50, layer: 'public' },
        { id: 'wb_azure_hist', category: '历史', keys: ['上古', '仙门', '封印'], content: '上古仙门因觊觎长生而自毁，残留力量被封于禁地裂隙。传闻失踪皆与仙门遗产现世有关。', priority: 45, layer: 'secret' },
      ],
      npcs: [
        { name: '云清长老', regionId: 'sect', story: '太清剑宗执事，深谙禁地之秘。', memories: [{ category: '初见', text: '云清抚须打量你，温声问你的来意。', tags: ['云清', '来意'] }] },
        { name: '苏婉', regionId: 'sect', story: '失踪的天资弟子，留下带血玉简。', memories: [{ category: '过往', text: '有人说失踪前夜，她在禁地外与人争执。', tags: ['苏婉', '失踪', '禁地'] }] },
        { name: '血衣客', regionId: 'market', story: '坊市神秘散修，唯利是图。', memories: [{ category: '初见', text: '血衣客压低兜帽：想知道路？拿灵石来换。', tags: ['血衣客', '灵石', '消息'] }] },
      ],
      storyline: '天资弟子苏婉离奇失踪，遗下一枚封锁的传讯玉简。太清剑宗欲盖弥彰，魔门暗中渗透坊市，一切线索指向宗门后山封印着上古仙门裂隙的禁地——是查明真相，还是被仙门遗泽吞噬，取决于你。',
    },
    regions: {
      gate: { id: 'gate', name: '太清山门', connectsTo: ['peak', 'market'], desc: '云海翻涌，三十六峰若隐若现，剑鸣铮铮。' },
      peak: { id: 'peak', name: '主峰藏经阁', connectsTo: ['gate', 'forbidden'], desc: '丹墀玉阶、典籍浩瀚，长老云清常驻于此。' },
      forbidden: { id: 'forbidden', name: '后山禁地', connectsTo: ['peak'], desc: '灵气紊乱，草木枯荣交错，隐约传来裂隙的低语。' },
      market: { id: 'market', name: '青冥坊市', connectsTo: ['gate', 'blood'], desc: '散修云集、摊位绵延，法器丹药与流言在此流转。' },
      blood: { id: 'blood', name: '暗巷据点', connectsTo: ['market'], desc: '坊市尽头的阴影，血衣客等江湖人秘密交易之地。' },
    },
    startRegion: 'gate',
    attributes: [
      { id: 'linghui', label: '灵慧', min: 1, max: 20, cost: 'linear' },
      { id: 'jianxin', label: '剑心', min: 1, max: 20, cost: 'linear' },
      { id: 'danhuo', label: '丹火', min: 1, max: 20, cost: 'linear' },
      { id: 'zhenfu', label: '真符', min: 1, max: 20, cost: 'linear' },
      { id: 'shenshi', label: '神识', min: 1, max: 20, cost: 'linear' },
      { id: 'tipo', label: '体魄', min: 1, max: 20, cost: 'linear' },
    ],
    attributePoints: 60,
  },
];

export function presetById(id) {
  return PRESET_WORLDVIEWS.find((p) => p.id === id) ?? null;
}

// 脱敏列表（不下发属性维度，仅 id/name/desc 供前端选择）。
export function presetList() {
  return PRESET_WORLDVIEWS.map((p) => ({ id: p.id, name: p.name, desc: p.desc }));
}
