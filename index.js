(() => {
  "use strict";

  const {
    Plugin,
    showMessage,
    fetchPost,
    openTab,
    openMobileFileById,
    getFrontend,
  } = require("siyuan");

  const NAME = "轻迹";
  const DATA_KEY = "settings";
  const DOCK_TYPE = "TimeTrailDock";
  /* 配置里的默认值版本号：改了一批「默认应该是什么」时 +1，
     onload 就会把老配置整体迁到新默认值一次（迁完写回这个号，不再重复迁）。
      这样新的默认值对老用户也生效，而迁移之后用户自己的选择不会再被覆盖。 */
  const DEFAULTS_VERSION = 4;
  /* 侧栏 Dock 的标题。它同时出现在两个地方：侧栏面板的标题、设置 → 快捷键里的条目名。
     坑：思源会把这份标题存进工作空间的本地存储（data/storage/local.json 的
     local-plugin-docks），之后**一直拿存档覆盖插件里的值** —— 所以光改这个常量，
     老用户界面上一辈子显示旧名（轻迹曾经叫「时迹」，就是这么被冻住的）。
     配套的 _syncDockMeta() 会在注册 Dock 之前把存档里的旧标题校正过来。 */
  const DOCK_TITLE = NAME;
  /* 两个快捷键，各管各的（记号跟思源默认键位同一套：⌘ = Ctrl、⌥ = Alt，
     Windows 上显示成 Ctrl+Alt+X）：
       TAB_HOTKEY  —— 「打开轻迹」命令：唤出 / 聚焦日历标签页，也就是主区域那个 tab；
       DOCK_HOTKEY —— 侧栏面板本体：展开 / 收起那个面板。
     为什么必须分成两条两个键：Dock 的快捷键语义固定是「开关这个面板」，
     唤不出标签页；命令反过来也开不了面板。两个都要，就只能各挂各的。 */
  const TAB_HOTKEY = "⌥⌘N";
  const DOCK_HOTKEY = "⌥⌘O";
  /* 日历标签页：addTab 注册用的类型名；openTab 时以 name + 该值作为 custom.id */
  const CAL_TAB_TYPE = "TimeTrailCalendar";

  /* 日历标签页里已经接了视图的段位。八个都接上了 ——
     以后再加段位，不在这里的点了只切高亮、不换内容。 */
  /* board（工作台）= 一屏总览仪表盘，今天 / 习惯 / 记录统计三组从上往下排：
       今天     —— 今日进度（永远说「今天」，与周期无关）
       习惯     —— 完成热力图 + 习惯打卡点阵
       记录统计 —— 周期概览 / 记录热力 / 分布 / 明细 / 走势 / 时长 / 类型分布
       另加     —— 类型时间轴 + 指标走势
     它原本与「统计」（stats）并列，两个段位摆在一起晃眼：**统计那 8 块里有 6 块
     也是记录统计**，只是度量不同（一个数条数、一个看习惯达标），所以并成一个。
     stats 段位已退役 —— 它的区块由 _buildStatsParts() 交给工作台拼装；
     老存档里的 calTabViews.stats 不再被读取，_calViewOn() 对不在表里的 key 一律
     返回 false，于是正在看 stats 的会话 / 程序化跳转都会自动落到可用段位。 */
  const CAL_TAB_VIEWS = ["month", "week", "three", "day", "table", "map", "habit", "board", "metric"];

  /* 段位中文标签：顶栏 seg() 与设置里「视图显示」的芯片共用一份，改一处两边都跟着变 */
  const CAL_TAB_VIEW_LABELS = {
    month: "月",
    week: "周",
    three: "三",
    day: "日",
    table: "表格",
    map: "图谱",
    habit: "习惯",
    board: "工作台",
    metric: "指标",
  };

  /* 图谱「自定义筛选」的时段档位：按记录开始时间落点判断，左闭右开。
     凌晨 00–06、上午 06–12、下午 12–18、晚上 18–24；没有时间的记录
     在选择具体时段时不参与（全天不过滤）。 */
  const CAL_MAP_PERIODS = [
    { value: "morning", label: "上午", from: 360, to: 720, time: "06:00–12:00" },
    { value: "afternoon", label: "下午", from: 720, to: 1080, time: "12:00–18:00" },
    { value: "evening", label: "晚上", from: 1080, to: 1440, time: "18:00–24:00" },
    { value: "night", label: "凌晨", from: 0, to: 360, time: "00:00–06:00" },
  ];

  /* 图谱自定义筛选的默认值。kw 原样保存输入方便继续编辑；其他字段为空 = 不限。 */
  const CAL_MAP_CUSTOM_DEFAULT = {
    kw: "",
    period: "",
    status: "",
    rangeFrom: "",
    rangeTo: "",
  };

  /* —— 「间隔」块属性（旧兼容槽位，默认不再写入） ——
     表格 / 时间轴里的「间隔」列一直是渲染时现算的；早期为了给代码片段 / 主题
     在块上直接显示，曾把它落成块属性。
     ⚠️ 这正是 2026-12 多端冲突的根因：间隔依赖「同一篇日记里还有哪些记录」，
     两端离线期间各记各的，同一条记录会算出不同值；两端各写一次，
     同步时就判成「同一块改成不同值」→ 整篇生成 Conflicted 副本。
     现在默认改为运行时显示（见 INTERVAL_VIEW_ATTR），不再写这个属性；
     键名仍保留，供手动打开兼容开关时使用。
     键名跟随「属性名前缀」设置：custom-<前缀>-interval（默认 custom-lifelog-interval），
     与 custom-lifelog-time / -type / -content 同一族。
     值是表格那一列的原文（8分 / 1时22分），算法跟随「时间计算模式」+ 类型统计口径：
       结束模式（默认）= 当前 − 上一条；开始模式 = 下一条 − 当前；
       「只记录」的类型整条退出链，「起点」是断点；
       没有邻居（文档里第一条 / 最后一条）或间隔非正 → 空串（把属性清掉）。
     ⚠️ 2026-10-08 的历史教训：这里原先写的是番茄速记那两个**固定名字**的属性
     （custom-tomato-idea-time / -interval，专供番茄工具箱读取）。那是别人家的槽位 ——
     番茄工具箱的 calcTimeInterval 会按**块的创建时间**重算同一个属性再覆盖回来，
     记录时间被事后改过时两边数字就分叉，同一个块一会儿 55m 一会儿 12m。
     现在只写自己家的属性：单一写入方，结构上不可能再被覆盖。
     但这仍然挡不住「两端各自算、各自写」—— 所以默认已停写，见上面的说明。 */
  const LIFELOG_INTERVAL_KEY = "interval";
  /* 运行时给块挂的「间隔」展示属性（data-tt-interval）。
     注意：它不是思源的块属性，不会被写进 .sy、不会同步、也不进数据库。
     原来的 custom-<前缀>-interval 是按「邻近日记条目」现算的派生值，
     两端离线期间看到的条目不同 → 算出来不同 → 同步时同一块两边值不一样
     → 整篇生成 Conflicted 副本。现在间隔只在这里按需渲染，
     文档里只保留「记录本身」的事实（time / type / content / date / created）。 */
  const INTERVAL_VIEW_ATTR = "data-tt-interval";
  /* 运行时「这条记录当前没有间隔」的标记。
     和 data-tt-interval 分开：空串的 attr() 仍会占位，也会让内核的 ::after
     空格重新显形；用独立标记既能压掉旧 custom-*-interval 的兜底显示，
     又不会触发角标 / 行内布局。 */
  const INTERVAL_NONE_ATTR = "data-tt-nointerval";
  /* 任务完成状态落在块属性上：custom-<前缀>-taskdone，值 "1" = 已完成，空串 = 未完成。
     为什么存块属性而不是另开一份插件数据：
       1. 它天然跟着块走 —— 记录被剪切 / 移动 / 导出，完成状态一起过去；
       2. 主题 / 代码片段能直接用 [custom-lifelog-taskdone="1"] 写样式；
       3. 与 time / type / content 同族，改属性前缀时一起改，不用迁移第二套键。
     老记录没有这个属性 = 未完成，零迁移。 */
  const TASK_DONE_KEY = "taskdone";
  /* 时长文案：与时间轴 / 表格里的 fmtDur 同一份口径（>60 分钟走「N时M分」） */
  const fmtDurText = (min) => {
    const h = Math.floor(min / 60);
    const mm = min % 60;
    return h > 0 ? `${h}时${mm}分` : `${mm}分`;
  };
  /* 记录改动后延迟多久做一次间隔属性同步：太紧跟在删除后面查库，
     内核可能还没把块删掉，算出来的邻居就是错的；顺带把连续打字 /
     批量扫描攒成一次。 */
  const INTERVAL_SYNC_DELAY = 800;

  /* ---- 指标（从记录内容里抽数值画折线） ----
     指标 = 一条「从记录内容里抽出来的数值序列」：内容里写「体重 65.5」，就有对应的体重走势。
     定义只存在插件设置里（data.metricGroups），解析**只读不写** ——
     不写回文档、不加块属性，卸载插件不会在用户笔记里留下任何痕迹。
     一个指标的要素（管理弹窗里逐项可改）：
       match    匹配词：内容里出现任一才算这条记录（如「血糖」）
       exclude  排除词：出现就跳过（比如同时记了别人的数据，用词一挡就不算自己的）
       split    分线词：把同一指标拆成多条折线（血糖拆成空腹 / 餐后）
       pick     同一条内容里有多个数字时怎么取（最后 / 平均 / 最大 / 最小 / 求和）
       kind     数值类型：数字 / 时长（时长认「7小时30分」「7.5h」「7:30」）
       scale    默认尺度：日 / 周 / 月 —— 同一份数据换个粒度看，这就是「看大类」
       bucket   同一个桶里落进多条记录时怎么并成一个点
       decimals 小数位、unit 单位、target 目标值（可选）、color 颜色
       default  默认值（可选）：窗口里**没记录到**的那个桶用它补点 ——
                「连续天数」这类每天都有意义、断一天就该归零的数字最需要它，
                没记录的那天照样有点，折线不会断成一截一截
       ref      参考线（可选）：打开后在折线图上按全部数据画三条横向虚线 ——
                最大值（顶）、平均值（中）、最小值（底），与手填的 target 线并存
     存储结构照抄 typeGroups（{name, desc, items}），管理弹窗复用那套 .tt-modal 骨架。 */
  const METRIC_PICKS = [
    { value: "last", label: "最后一个" },
    { value: "first", label: "第一个" },
    { value: "max", label: "最大值" },
    { value: "min", label: "最小值" },
    { value: "avg", label: "平均值" },
    { value: "sum", label: "求和" },
  ];
  const METRIC_BUCKETS = [
    { value: "last", label: "最后一条" },
    { value: "first", label: "第一条" },
    { value: "avg", label: "平均值" },
    { value: "max", label: "最大值" },
    { value: "min", label: "最小值" },
    { value: "sum", label: "求和" },
  ];
  const METRIC_SCALES = [
    { value: "day", label: "日" },
    { value: "week", label: "周" },
    { value: "month", label: "月" },
  ];
  /* 数值类型：auto 是默认档（UI 不再让人选，解析时自己判），
     number / duration 留着给老配置与「就是想强制按某种读」的场合 */
  const METRIC_KINDS = [
    { value: "auto", label: "自动" },
    { value: "number", label: "数字" },
    { value: "duration", label: "时长" },
  ];
  /* 指标段位看多长一段（近 N 天；0 = 全部，从最早一条记录那天算起） */
  const METRIC_SCOPES = [
    { value: "30", label: "近 30 天" },
    { value: "90", label: "近 90 天" },
    { value: "365", label: "近一年" },
    { value: "0", label: "全部" },
  ];
  const METRIC_SCOPE_DEFAULT = "90";

  /* 工作台段位看的那一段：**过去一年**，右端是锚点（默认今天）。
     顶栏的翻页 / 今天挪的就是这个锚点 —— 整屏（热力 / 打卡 / 指标）跟着滚。
     热力图本来就该按年读（参考图那 53 列），所以窗口长度固定，不做范围段位。 */
  const BOARD_SPAN_DAYS = 365;
  const BOARD_STEP_DAYS = 30;

  /* ---- 工作台的页内分类（胶囊段位）----
     「统计」并进来之后这一屏有 14 块，一路往下滚又长又找不到想看的那段，
     所以照 pinch 那套给它加一条页内胶囊（`.stats-tabs` 同款：圆角胶囊、
     选中态反色实心）。

     划分**只按内容归属**，不按"哪个视图搬来的"，三条规矩：
       ① 「今日进度」**不进分类**，它是这一屏的常驻页头 —— 那张卡说的是"今天"
          （问候 / 日期 / 今日习惯进度 / 随想字数 / 今日日记入口），
          与「看哪一段时间」无关，塞进任何一个周期分类都不对。
       ② 剩下 13 块按数据域分四类，**每块只归一类、不重复**：
            习惯 —— 完成热力 / 打卡点阵（习惯视角）
            记录 —— 周期概览数字卡 / 记录热力 / 每日记录 / 分布 / 每日走势。
                   数字卡里那 6 个数（记录次数、有记录天数、日均、单日最多、
                   类型数、连续天数）**全部由记录算出**，所以它属于这里，
                   不属于"概览"。
            类型 —— 类型时间轴 / 类型时长汇总 / 统计明细 / 类型分布环形
                   （数组里的顺序就是铺法，自上而下）
            指标 —— 指标走势
       ③ 「概览」这个分类**不要**：它原本是"把统计与习惯的关键信息合在一屏"的
          过渡说法，内容本来就分属"今天"和"记录"。硬凑一个"什么都放一点"的
          概览，只会让同一份数据在一屏里被算两遍，也让人怀疑两处是不是不一样。

     分类状态只活在内存（与 _calTabStatsPeriod 同套做法），不落盘 ——
     切分类是最频繁的交互，不该每次都触发运行期写盘。
     keys 是块的代号，与 _buildHabitBoardHtml 里那张 blockHtml 表一一对应。 */
  /* ⚠️ 块代号**全表唯一**。曾经栽过：习惯那块从 "heat" 改名成 "trend"，
     正好撞上记录分类里原有的 "trend" —— blockHtml 是个对象字面量，
     同名后者胜，于是习惯分类放出来的是记录那张「每日走势」，
     而新做的卡片被静默挤掉。单测现在会查重复，改代号时别偷懒。 */
  const BOARD_TABS = [
    { value: "habit", label: "习惯", blocks: ["trendDelta", "habitGrid"] },
    { value: "record", label: "记录", blocks: ["cards", "recHeat", "daily", "dist", "trendLine"] },
    /* 任务：只数「被标成任务的那些类型」。紧挨着「记录」是有意的 ——
       任务本来就是记录的一个子集，两页连着读：先看记了多少，再看做完多少。 */
    { value: "task", label: "任务", blocks: ["taskStats", "taskRhythm"] },
    {
      value: "type",
      label: "类型",
      /* 顺序就是铺法（渲染直接按这个数组来），自上而下：
         类型时间轴 → 类型时长汇总 → 统计明细 → 类型分布。 */
      blocks: ["timeline", "duration", "detail", "typeDist"],
    },
    { value: "metric", label: "指标", blocks: ["metric"] },
    /* 回顾：上下两张卡（随机一批 + 按年分布）。它原先常驻在工作台页头，
       现在挪成独立分类 —— 页头只留「今天」，"翻旧账"是另一种读法，
       混在同一屏里两边都看不痛快。 */
    { value: "review", label: "回顾", blocks: ["reviewCard", "reviewFoot"] },
  ];
  const BOARD_TAB_VALUES = BOARD_TABS.map((t) => t.value);
  /* 工作台两张「类型」卡**各自的默认周期**（卡头那颗 pill 的初值）。
     用户在卡上按过 pill 之后就看他选的，按「今」或顶栏「今天」复位到这里。
     集中在一处是有原因的：这个字面量原本散在三个地方（构造函数初始化、
     卡片的「今」、顶栏的「今天」），改一处漏一处就会出现
     「按了今天，卡还停在别的周期」这种同一屏对不上的状态。
       dur  —— **月**：它是"这段时间各类型各花了多久"，按年看时每行几百小时、
               长短差异被压平，按月才看得出差别（这是使用者的明确要求）；
       tl   —— 日：时间轴本来就是单日的读法。 */
  const BOARD_CARD_PERIOD_DEFAULT = { dur: "month", tl: "day" };
  /* 默认停在「习惯」：今日进度已经把"今天"答了，接着最想知道的
     就是"这一年的习惯坚持得怎么样"（完成热力是这一屏最醒目的一张）。 */
  const BOARD_TAB_DEFAULT = "habit";

  /* ---- 习惯视图 ----
     习惯 = 用户从「记录类型」里自己挑出来的几个（挑哪些存在 settings.habitTypes，
     是个类型名数组）。挑中的类型才追踪，没挑的不算 —— 不然「记录」这种量大又杂的
     类型会把习惯页塞满，看不出什么。
     目标模型四要素（settings.habitConfig，每个习惯各一份）：
       单位 unit      = 次数 | 分钟（当天该类型记了几次 / 累计多少分钟）
       方向 dir       = 好习惯（达到目标算达标）| 坏习惯（低于目标算达标，如「玩手机 < 2 小时」）
       周期 period    = 日目标 | 周目标 | 月目标
       目标 goal      = 一个数字；周 / 月目标另有计法 goalUnit = 合计（整段周期累计）| 天数（周期内达标天数）
     年热力图 5 级色的来源：
       日目标 → 当天值与目标的倍数（≥1 倍 = 等级 1 … ≥5 倍 = 等级 5；
                坏习惯反过来，达标不上色、超出才上色，超得越多颜色越深）；
       周 / 月目标 → 周期内**累计**进度的步进带（有记录 = 等级 1，≥25% = 2，≥50% = 3，
                ≥75% = 4，≥100% = 5）—— 一天一天看着累计条往目标走。
     连续 / 最长按各自周期结算：日目标数天、周目标数周、月目标数月。

     ---- 三条「内容口径」（2026-10-08 新增，全部照 指标模块 的 match/exclude 语义）----
     原先一个习惯只认「类型」：同类型的记录统统算数。可有时候同一个类型里
     只有一部分内容真的算这个习惯（「运动」下面「跑步 5 公里」算、「拉伸 3 分钟」不想算），
     这时候就需要按**内容**再筛一道：
       match    命中词：内容里出现任一个才算（留空 = 全都要，老配置零迁移）
       exclude  排除词：出现就跳过（优先级高于命中词）
       num      数字次数：打开后，一条记录贡献的「次数」不再是固定的 1，
                而是**从内容里抽出的数字**（「做了 20 个俯卧撑」→ 20 次），
                一条内容里多个数字时按 pick 那档合并（默认求和）。
                抽不到数字的记录贡献 0 —— 它确实没说自己做了几个。
     筛出来的每条记录，时长（分钟口径）仍按原样累加，与这三条互不干扰。 */
  const HABIT_UNITS = [
    { value: "count", label: "次数" },
    { value: "min", label: "分钟" },
  ];
  /* 「数字次数」一条内容里出现多个数字时怎么并成一个（默认求和 —— 计次场景最自然） */
  const HABIT_NUM_PICKS = [
    { value: "sum", label: "求和" },
    { value: "last", label: "最后" },
    { value: "max", label: "最大" },
    { value: "min", label: "最小" },
    { value: "avg", label: "平均" },
  ];
  /* 旧版 5 档阶梯已退役：等级色改由目标值自动推导（见文件头「习惯视图」说明），
     这里只保留「目标值兜底」—— 迁移不出目标值时按单位给默认 */
  const HABIT_GOAL_DEFAULT = { count: 1, min: 30 };
  const HABIT_DIRS = [
    { value: "good", label: "好习惯" },
    { value: "bad", label: "坏习惯" },
  ];
  const HABIT_PERIODS = [
    { value: "day", label: "日" },
    { value: "week", label: "周" },
    { value: "month", label: "月" },
  ];
  const HABIT_PERIOD_LABEL = { day: "每天", week: "每周", month: "每月" };
  const HABIT_GUNITS = [
    { value: "value", label: "合计" },
    { value: "days", label: "天数" },
  ];
  /* ---- 习惯的「维持成本」档 ----
     出处是一套讲「国策」的思路：好的个人规则应当为生活中的选项做**减法**，
     而不是加法。被动 / 半被动 / 机制型的规则维护成本几乎为零、逻辑上不可能崩溃，
     是「根国策」的绝佳选择；纯主动的规则每次都要重新过一遍意志力，
     一崩就是整条链跟着崩（而拆开的小规则，崩一个其余照样存活）。

     这也是前置关系图一直缺的一个维度：你很容易拿一个**需要意志力**的习惯，
     去撑另一个**需要意志力**的习惯 —— 那样链条其实很脆。四档由硬到软：
       mech    机制  —— 设一次就不用管（23:00 自动把屏幕调成黑白、闹钟、自动化规则）
       passive 被动  —— 特定场景下「不做某事」（起床后 30 分钟内不碰娱乐 App）
       semi    半被动 —— 挂在几乎必然发生的触发上，「如果 A 就 B」（进门就开 15 分钟闹钟）
       active  主动  —— 每次都要自己决定（每天喝 5 杯水）

     **不标就是没标**：不参与任何判断、图上也不画 —— 这块是「告示牌」，
     杵在那儿提醒你可以用这个技巧，不想用的人完全不受影响（老配置零迁移）。 */
  const HABIT_COSTS = [
    { value: "mech", label: "机制" },
    { value: "passive", label: "被动" },
    { value: "semi", label: "半被动" },
    { value: "active", label: "主动" },
  ];
  const HABIT_COST_LABEL = {
    mech: "机制",
    passive: "被动",
    semi: "半被动",
    active: "主动",
  };
  /* 关系图那根竖条按「这条支撑有多硬」分三档配色（不是四档）——
     机制与被动都是一次设定之后再不用管，合成同一档，少一次辨认 */
  const HABIT_COST_LEVEL = {
    mech: "hard",
    passive: "hard",
    semi: "mid",
    active: "soft",
  };
  /* 低维护成本的三档：「建议起点」优先挑这几个（胜于易胜）。
     注意 key 只可能是上面四档或空串（读取时已白名单校验），查表是安全的。 */
  const HABIT_COST_LOW = { mech: 1, passive: 1, semi: 1 };
  /* 四档各是什么意思：设置面板那行的悬停提示。顺带把「再点一次取消」说清楚 */
  const HABIT_COST_TIP =
    "机制：设一次就不用管 · 被动：特定场景下不做某事 · 半被动：如果 A 就 B · 主动：每次都要自己决定。再点一次同一档 = 取消标注";
  /* 习惯「查看窗口」的快捷预设：存的是**名字**不是日期 —— 相对「今天」每次现算，
     所以「本月」到了下个月自己就是新的一月，不会停留在旧区间。
     留空的 value 表示「跟随顶部」（不存任何东西），这也是老数据的状态。 */
  const HABIT_VIEW_PRESETS = [
    { value: "", label: "跟随顶部" },
    { value: "month", label: "本月" },
    { value: "prevMonth", label: "上月" },
    { value: "d7", label: "近 7 天" },
    { value: "d30", label: "近 30 天" },
    { value: "d100", label: "近 100 天" },
    { value: "custom", label: "自定义" },
  ];
  /* 预设名 → 胶囊上显示的短标签（custom 的标签由具体起止日期算出来） */
  const HABIT_VIEW_LABEL = {
    month: "本月",
    prevMonth: "上月",
    d7: "近 7 天",
    d30: "近 30 天",
    d100: "近 100 天",
  };

  /* ---- 习惯关系图（前置习惯）的几何 ----
     需求：一个习惯总也养不成的时候，往回找它的**前置习惯** ——
     先做阻力最小的那一步，目标习惯才立得住。

     关系图按前置链分层，像一张自上而下的国策树：
     没有前置的在最上面，有前置的排在下一层；同层左右铺开，
     节点是绝对定位的卡片、连线是铺在下面的一层 SVG。
     三个尺寸都写死，**不测 DOM** —— 卡片等宽等高、列距一致，
     连线才不会忽长忽短；也因此这一块不需要像指标折线那样二次成图，
     重绘成本几乎为零（几十张卡也只是几十个 div）。 */
  /* 卡片宽度不变；同层相邻卡片之间留 24px，层与层之间留 58px 走连线。
     同层节点多了就横向滚动，卡片不压缩，连线才对得上。 */
  const CHAIN_CARD_W = 184;
  /* 卡片高度必须与 index.css 里 .north-caltab-chain-card 的 height 一致 ——
     连线端点按这个数算，两边差一点箭头就扎不进卡片 */
  const CHAIN_CARD_H = 86;
  /* 同层节点之间的水平空档 */
  const CHAIN_COL_GAP = 24;
  /* 层与层之间的垂直空档：要放得下「向下 → 拐弯 → 进卡片」这段曲线 */
  const CHAIN_ROW_GAP = 58;
  /* 跨层连线走就近竖向通道时，相邻两条通道错开的横向间距；
     万一所有近路都被卡片挡住，最右侧兜底走廊也用这个档位 */
  const CHAIN_LANE_GAP = 10;
  /* 关系图卡头那枚展开 / 收起箭头：内联 path，不依赖思源图标清单
     （与习惯分组那张卡的 chev 同一个形状，收起时由 CSS 转 90°） */
  const CHAIN_CHEV_SVG =
    '<svg class="north-caltab-chain-chev" viewBox="0 0 24 24" width="12" height="12"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  /* 门槛的单位后缀：3 次 / 30 分 */
  const habitUnitLabel = (unit, v) => (unit === "min" ? `${v} 分` : `${v} 次`);
  /* 目标一句话：每天 ≥ 5 次 / 每周 ≥ 3 天 / 每月 < 10 次 —— 卡片上的小徽标用。
     设了时间范围再追加一段「9月1日 ~ 9月24日」（只填一头的那头显示 …），
     四种卡片（年 / 周 / 月 / 日）头部都走这里，改一处全都有。 */
  const habitDayShort = (s) => {
    const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${+m[2]}月${+m[3]}日` : "";
  };
  const habitGoalText = (cfg) => {
    const p = HABIT_PERIOD_LABEL[cfg.period] || "每天";
    if (cfg.period !== "day" && cfg.goalUnit === "days") {
      return `${p} ≥ ${cfg.goal} 天`;
    }
    const base = `${p} ${cfg.dir === "bad" ? "<" : "≥"} ${habitUnitLabel(cfg.unit, cfg.goal)}`;
    if (cfg.start || cfg.end) {
      return `${base} · ${cfg.start ? habitDayShort(cfg.start) : "…"} ~ ${cfg.end ? habitDayShort(cfg.end) : "…"}`;
    }
    return base;
  };

  /* ---- 日历数据源 ----
     lifelog = 我们自己记的 LifeLog 记录（默认，读块属性）；
     docs    = 思源里**创建的文档**，按创建时间排到日历上。 */
  const CAL_SOURCE_OPTIONS = [
    { value: "lifelog", label: "LifeLog 记录" },
    { value: "docs", label: "创建的文档" },
  ];
  const CAL_SOURCE_DEFAULT = "lifelog";
  const normCalSource = (v) => (v === "docs" ? "docs" : CAL_SOURCE_DEFAULT);

  /* 「创建的文档」一次最多取多少条：本年的全部文档，这个值只是兜底 ——
     一年写的文档数真超过它就把这个数字调大，别让它静默截断。 */
  const CAL_DOCS_LIMIT = 999999;
  /* 记录源查询的上限：设一个「实际上限」—— 正常使用等于不设限，
     天花板只防极端情况（误导入产生海量块时拖垮查询）。
     列都是挑过的（不拖正文），十万行级也在毫秒到百毫秒之间。 */
  const CAL_RECORDS_LIMIT = 999999;

  /* 表格视图的列定义：一处定义同时长出 colgroup 与表头 ——
     加列 / 改列宽 / 改列名只动这里，表头文字与列宽永远对得上。
     icon 必须是思源真实存在的图标 id（litheness 里核对过：
     iconClock / iconTag / iconParagraph / iconHistory 都在，写错会渲染成空框）。
     「时间」列 145px 是配着它那 53px 左缩进算的（见 `.north-caltab-table-row td.north-caltab-table-time`）：
     53（缩进）+ 78（「03:57 - 04:57」这种 13 字符实测宽度）+ 10（右内边距）= 141，留几像素余量。
     时间文字定长，按 13 字符算就够；缩进量要改，这一列跟着加减。 */
  const CAL_TABLE_COLS = [
    { key: "time", label: "时间", icon: "iconClock", width: "145px" },
    { key: "type", label: "类型", icon: "iconTag", width: "92px" },
    { key: "content", label: "内容", icon: "iconParagraph", width: "" },
    { key: "dur", label: "时长", icon: "iconHistory", width: "76px", num: true },
  ];

  /* ---- 时间轴视图（周 / 三日 / 日）尺寸 ----
     HOUR 是一小时的基准像素高度：小时高是「弹性」的 —— 记录密集的小时会被
     _calTimelineLayout 撑高，稀疏小时维持这个值；最终整天总高由 JS 内联写成
     CSS 变量 --tt-wv-total 传给样式表，这里就是基准的唯一来源。
     MIN_BLOCK 是块的最小高度，避免极短的活动被压成一条看不见的线。
     SHOW_TIME 是「放得下两行」的高度门槛 —— 低于它就改成标题与时间同一行，
     硬塞两行会被裁掉半行，比挤一行更难看。
     「没有参照」的那一条（结束模式的当天首条 / 开始模式的当天末条 / 起点）不给跨度，
     块高直接落到 MIN_BLOCK —— 详见 _resolveDayRanges 里 solo() 的说明。 */
  const WEEK_HOUR_H = 40;
  const WEEK_MIN_BLOCK_H = 22;
  const WEEK_SHOWTIME_H = 36;
  /* 相邻块之间的最小空隙：记录工具的记录常常几分钟一条，块又保底 22px 高，
     按时间比例硬摆必然叠字。摆块时保证相邻块至少隔这么多像素。 */
  const WEEK_EVENT_GAP = 2;
  /* 进入时间轴视图时先滚到这里（小时数）：活动基本都在白天，从 00:00 开始要滚很久 */
  const WEEK_INITIAL_HOUR = 7;

  /* 每小时高度的档位（px）。Ctrl+滚轮 在这些档位之间走，设置里那个下拉也用
     同一份清单 —— 两边共用一个值，不会出现「滑轮滚过之后设置对不上」。
     ⚠️ 它是**基准**高：记录密集的小时仍会在它之上被 _calTimelineLayout 撑高。
     缩放窗口上下限就是清单首尾，别把档位写到 16 以下（刻度文字会挤在一起）。 */
  const TL_HOUR_STEPS = [24, 32, 40, 60, 80, 120, 160, 240];
  /* 单个小时最多被撑到基准的多少倍。
     这是个**兜底闸**：撑高的目标是「本小时起始的那些记录都留在本小时的刻度带里」，
     但记录全挤在一小时最后一分钟时，那个方程的解会发散（f→1 时分母趋零）。
     超过这个倍率就停止撑高，让那一小时溢出 —— 用一个能看的视图换极端情况下的
     严格贴合（用户可以把小时高调大，闸门按倍率同步放大，再密集也压得住）。 */
  const TL_HOUR_MAX_RATIO = 16;
  /* 单个小时「需要多高」的不动点迭代上限（轮）。
     需要多高是自身高度的函数，斜率 = 本小时最靠后的块起始偏移（<1），
     所以单调收敛，轮数只影响逼近精度：块起始整点附近 → 一两轮定死；
     块全挤在本小时最后一分钟（斜率→1）→ 要几十轮。
     取 128 是给「一小时里十几个每分钟一条」这类真实可达的密集情况留足余量，
     成本可忽略（真跑满 128 轮只会出现在极端密集的小时，且每轮只是扫一遍
     本小时的记录；值一旦不再变化就 break，稀疏小时一轮都不多跑）。 */
  const TL_SOLVE_ROUNDS = 128;
  /* 档位清单里找不到时回落到哪一档（也是默认值） */
  const TL_HOUR_DEFAULT = WEEK_HOUR_H;
  /* 时间轴视图里「光标下那一分钟」的暂存：Ctrl+滚轮 重绘后照它还原滚动位置，
     缩放才会以光标为中心而不是整体跳走。用一次就清。 */
  /* （字段是 this._calTabWvScrollAnchor，结构 { min, offset }） */

  /* 思源块 / 文档 ID，避免把外部文本拼进 SQL */
  const ID_RE = /^[0-9a-z-]{8,64}$/;

  /* 记录行格式：19:52 记录：内容
     时间与类型之间为空白；类型为不含空白与冒号的一串；内容取其后全部文字。 */
  const LINE_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?\s+([^：:\s]+)[：:]\s*(.+)$/;
  /* 同上，但只匹配到冒号为止、不要求后面有内容。
     用来判断「类型是不是已经敲定了」—— 着色看它，落库仍看 LINE_RE。 */
  const LINE_TYPED_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?\s+([^：:\s]+)[：:]/;

  /* 块属性名前缀：custom-<prefix>-<key>
     两端固定不变：custom 与 key（content / type / time / date / created / updated 共 6 个），
     只有中间的 prefix 允许用户自定义，默认 lifelog。
     这 6 个键都会随 .sy 文档同步，所以它们的值必须是「确定性值」——
     同一个块 + 同一份内容，在任何设备上都必须算出同一个字符串。
     created / updated 这两个「时间戳」尤其要小心：
     写成「本机当前时间」的话，两台设备各写一份自己的，
     同步时就会把同一块判成「两边改成不同值」→ 整篇 Conflicted 文档。
     怎么算才安全，见 idPrefixDateTime / recordStamp 的说明。 */
  const DEFAULT_ATTR_PREFIX = "lifelog";

  /* 规范化用户输入的前缀：
     去掉 custom- 前缀，只保留小写字母、数字与连字符，压缩连续连字符，空值回退默认。 */
  const normAttrPrefix = (value) => {
    let s = String(value == null ? "" : value)
      .trim()
      .toLowerCase();
    if (s.indexOf("custom-") === 0) s = s.slice("custom-".length);
    s = s
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-{2,}/g, "-")
      .replace(/^-+|-+$/g, "");
    if (s.length > 24) s = s.slice(0, 24).replace(/-+$/g, "");
    return s || DEFAULT_ATTR_PREFIX;
  };

  /* 动态标记样式的 style 元素 id：按块属性把类型颜色映射到 --tt-c */
  const MARK_STYLE_ID = "tt-mark-style";

  /* 间隔角标样式的 style 元素 id：把记录间隔贴到块正文右侧。
     这一步纯粹是 CSS（::after + attr(属性名)），所以能随前缀变化整体重建，
     不需要任何逐块 JS —— 详见 _ensureIntervalStyle()。 */
  const INTERVAL_STYLE_ID = "tt-interval-style";

  /* 「思维导图视图」范围识别，用法见 _isInListMindmap()。
     思源两代之间把这套记号改过名，所以显式记号 + 模糊兜底都留着 ——
     少认一个，就会在对应版本上复发（3.8.6-alpha 已实测复发过一次）：
       3.8.5       容器 .list-mindmap，列表块带 data-list-mindmap-rendered
       3.8.6-alpha 容器 .mindmap-view，块带 data-mindmap-view-rendered，
                   专用块类型 NodeMindmap / 节点 NodeMindmapItem
     模糊兜底按「类名或块类型里带 mindmap」匹配祖先：思源这套记号不管怎么改名，
     mindmap 这个词一直在，以后再改名也不会又漏一次。 */
  const LIST_MINDMAP_SELECTOR = [
    /* 显式记号：两代写法都列上，改名前后哪个在都能命中 */
    ".list-mindmap",
    ".mindmap-view",
    "[data-list-mindmap-rendered]",
    "[data-mindmap-view-rendered]",
    "[custom-sy-list-mindmap]",
    /* 兜底：类名（list-mindmap__x / mindmap-view__x）或块类型（NodeMindmap[Item]）带 mindmap */
    '[class*="mindmap"]',
    '[data-type*="Mindmap"]',
  ].join(", ");

  /* 下划线线宽：默认 0.75px，可在插件设置「控制设置 / 下划线粗细」中调整。
     0 = 无，即不画线（只保留可选的「记录底色」）。
     这一档是给「和别的插件叠在一起」准备的：叶归等插件也会给 LifeLog 记录画底线，
     两家同时开着时两条线会挨在一起、看起来比设定值粗一倍。把这边设成「无」，
     标记还在（属性、底色、各视图照旧），只是不再抢那条线。 */
  const DEFAULT_MARK_LINE_WIDTH = 0.75;
  const MARK_LINE_OPTIONS = [
    { value: "0", label: "无" },
    ...[0.5, 0.75, 1, 1.5, 2].map((w) => ({ value: String(w), label: `${w}px` })),
  ];

  /* 规范化线宽：只接受候选档位（含 0 = 无），其余一律回退默认值。
     注意空值要走兜底：Number(null) 与 Number("") 都是 0，会被误判成「无」，
     所以先挡掉 null / undefined / 空串。 */
  const normLineWidth = (value) => {
    if (value === null || value === undefined || value === "") {
      return DEFAULT_MARK_LINE_WIDTH;
    }
    const n = Number(value);
    return MARK_LINE_OPTIONS.some((o) => Number(o.value) === n)
      ? n
      : DEFAULT_MARK_LINE_WIDTH;
  };

  /* 记录行底色：默认 3%（推荐档），可选「关闭」到 10%。
     3% 这一档很淡 —— 刚好能把记录行从正文里托出来一点，
     又不会在通篇记满的笔记里糊成一片色块。 */
  const DEFAULT_MARK_BG_OPACITY = 3;
  const MARK_BG_OPACITY_RANGE = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const RECOMMENDED_MARK_BG_OPACITY = 3;
  const MARK_BG_OPTIONS = [
    { value: "0", label: "关闭" },
    ...MARK_BG_OPACITY_RANGE.map((n) => ({
      value: String(n),
      label: n === RECOMMENDED_MARK_BG_OPACITY ? `${n}%（推荐）` : `${n}%`,
    })),
  ];

  /* 规范化底色不透明度：0 表示关闭，接受 0 到 10 的整数，其余回退默认 */
  const normBgOpacity = (value) => {
    if (value === null || value === undefined || value === "") {
      return DEFAULT_MARK_BG_OPACITY;
    }
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < 0 || n > 10) return DEFAULT_MARK_BG_OPACITY;
    return n === 0 || MARK_BG_OPACITY_RANGE.indexOf(n) >= 0 ? n : DEFAULT_MARK_BG_OPACITY;
  };

  /* 记录范围：决定哪些文档里的「时间 类型：内容」会被识别并打标。
     daily    —— 只认每日笔记（带 custom-dailynote-* 属性的文档），即旧行为；
     notebook —— 「日记笔记本」下的所有文档；
     all      —— 任意文档。 */
  const DEFAULT_RECORD_SCOPE = "daily";
  const RECORD_SCOPE_OPTIONS = [
    { value: "daily", label: "仅日记" },
    { value: "notebook", label: "指定笔记本" },
    { value: "all", label: "全部文档" },
  ];
  const normRecordScope = (value) =>
    RECORD_SCOPE_OPTIONS.some((o) => o.value === value)
      ? value
      : DEFAULT_RECORD_SCOPE;

  /* ---- 时间计算模式 ----
     决定一条记录里那个时间点怎么解释，全部视图共用同一套口径：
     Dock 时间线、日历时间轴的块位置、表格的起止与时长、统计的类型用时，
     都按这里选的模式算 —— 换模式只改解释方式，不改任何已存的数据。
     end   —— 结束模式（默认）：节点时间为结束时间，区间从同日上一条算到当前；
     start —— 开始模式：节点时间为开始时间，区间从当前算到下一条。
     两头没有参照的那一条（结束模式的当天首条、开始模式的当天末条）不编区间、
     也不计入时长 —— 只显示节点时间本身，宁可不计也不编一个 30 分钟出来；
     Dock 时间线在开始模式下会跨天拆段
     （当天算到 24:00，余下一段挂到次日开头）。
     记录的时间写成「08:30 - 09:30」这种显式区间时，无论选哪个模式都直接采用，
     不再按模式推 —— 用户自己写明的起止优先。
     注：结束模式在**日历的日视图里按天各算各的**，不跨天接前一天那条，
     否则一条隔夜记录会横跨整整一晚，撑出一个没有数据的长块。 */
  const DEFAULT_TIME_MODE = "end";
  const TIME_MODE_OPTIONS = [
    { value: "end", label: "结束模式" },
    { value: "start", label: "开始模式" },
  ];
  const normTimeMode = (value) =>
    TIME_MODE_OPTIONS.some((o) => o.value === value)
      ? value
      : DEFAULT_TIME_MODE;

  /* ---- 类型的「统计口径」（在时间计算模式之上再细分一层） ----
     时间区间是在「同一天的记录串」上两两相邻算出来的，但现实里有些记录
     只是想留一句「我干过这件事」，并不代表一段时长 —— 比如在两个任务中间
     插入一条喝水，本来只想看两个任务之间的间隔，却被喝水切成了两段。
     所以给每个类型再挂一个口径，分三档：
       normal 普通（默认）—— 既吃前一条的间隔，也给下一条当参照；
       off    只记录      —— 整条退出统计链：自己不计时长，也不给邻居当参照
                             （邻居会直接跨过它去接再上一条，喝水 / 休息 / 通勤用它）；
       anchor 起点        —— 不吃穿过它的那段间隔，但从它开始重新计时：
                             结束模式下它等同于「当天第一条」，
                             开始模式下它给前一段收尾（前一条不再往下延伸）。
     只影响**时间区间**：记录条数、习惯打卡、指标取值一切照旧 ——
     这也是「不写时间就不会进统计，可习惯又检索不到」那条死路的解法。
     口径挂在类型项自己身上（item.stat），类型改名时跟着走，不用另维护一份名单。 */
  const DEFAULT_TYPE_STAT = "normal";
  const TYPE_STAT_OPTIONS = [
    { value: "normal", label: "普通" },
    { value: "off", label: "只记录" },
    { value: "anchor", label: "起点" },
  ];
  const normTypeStat = (value) =>
    TYPE_STAT_OPTIONS.some((o) => o.value === value) ? value : DEFAULT_TYPE_STAT;
  /* 芯片上的提示语：点一下会切到下一档，所以每档都说清楚「现在是什么」+「点完是什么」 */
  const TYPE_STAT_TIPS = {
    normal: "普通：既吃前一条的间隔，也给下一条当参照。点一下改成「只记录」。",
    off: "只记录：不计入任何时间间隔，邻居会跨过它去接再上一条。点一下改成「起点」。",
    anchor: "起点：不吃穿过它的那段间隔，从它开始重新计时。点一下改回「普通」。",
  };

  /* ---- 「任务类型」 ----
     用户可以把某些记录类型声明成「任务」（存 settings.taskTypes，类型名数组）。
     这类记录在日历里换一套长相：任务卡（对勾 + 标题 + 跳转箭头），
     并且在顶栏多出一枚「只看任务」开关，一键把日历收成任务清单。

     为什么挂在类型上而不是给记录加字段：类型是用户已经在维护的那份名单，
     声明一次就自动覆盖全部历史记录，不用回头补数据；
     而「这条记录是不是任务」是**派生**信息，没必要在块属性里再存一遍。
     老配置里没有这个键 —— 读出来就是空数组，即「没有任务类型」，
     所有视图与旧版完全一致，零迁移。 */
  const normTaskTypes = (raw) => {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const list = [];
    raw.forEach((t) => {
      const name = String(t == null ? "" : t).trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        list.push(name);
      }
    });
    return list;
  };

  /* 底边线取类型色的百分比：颜色比底色深，保证线条清晰 */
  const MARK_LINE_MIX = 60;

  /* ---- 回顾（原「每日回顾」，已升成工作台的一个分类）----
     在工作台里挑几条**旧记录**出来回看，给长期记录一个「翻旧账」的入口。
     几条约束（每一条都对应一个具体的坑）：
       ① 选中结果**按周期确定**（周期 key + 换批序号做种子），同一周期怎么重绘
          都是同一批 —— 否则每刷新一次就换一批，"回顾"就变成了"抽奖"。
          想换就点卡片上的「换一批」。周期本身（天 / 三天 / 周 / 月）在设置里选。
       ② 只从**今天之前**的记录里挑：今天刚写的还没到回看的时候。
       ③ 第一批优先「往年同期」（同月同日 ± 容差）—— 巧合同一天比纯随机有记忆点；
          数量不够时再从全池补齐，不会因为池子小就空着。
       ④ 只读记录、不读「文档」数据源：文档的 content 是标题，
          回顾一串标题没有意义，所以这里跟指标视图一样固定读记录。 */
  const REVIEW_COUNT_OPTIONS = [
    { value: "1", label: "1 条" },
    { value: "3", label: "3 条" },
    { value: "5", label: "5 条" },
  ];
  const REVIEW_COUNT_MIN = 1;
  const REVIEW_COUNT_MAX = 30;
  const DEFAULT_REVIEW_COUNT = 3;
  const normReviewCount = (value) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return DEFAULT_REVIEW_COUNT;
    return Math.min(REVIEW_COUNT_MAX, Math.max(REVIEW_COUNT_MIN, n));
  };
  const REVIEW_SCOPE_OPTIONS = [
    { value: "1y", label: "近一年" },
    { value: "3y", label: "近三年" },
    { value: "all", label: "全部" },
    { value: "custom", label: "自定义" },
  ];
  const DEFAULT_REVIEW_SCOPE = "all";
  const normReviewScope = (value) =>
    REVIEW_SCOPE_OPTIONS.some((o) => o.value === value)
      ? value
      : DEFAULT_REVIEW_SCOPE;
  const DEFAULT_REVIEW_SCOPE_DAYS = 365;
  const normReviewScopeDays = (value) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return DEFAULT_REVIEW_SCOPE_DAYS;
    return Math.min(36500, Math.max(1, n));
  };
  /* 回顾周期：多久换一批。
       日 / 三日 / 周 / 月 —— 换的是"这一批什么时候翻页"，不是"回顾哪段时间"
       （后者是下面的「回顾范围」）。两件事分开，才有「每天翻一批近三年的旧账」
       这种组合；合成一个「每日 / 每周」选项就表达不出来了。
       三日档按"距 1970 的天数 / 3"分块，所以它是**滚动**的三天，
       不跟自然周对齐 —— 周已经有自己的档，没必要再塞一个"周一起算的三天"。 */
  const REVIEW_CADENCE_OPTIONS = [
    { value: "day", label: "每天" },
    { value: "3d", label: "每三天" },
    { value: "week", label: "每周" },
    { value: "month", label: "每月" },
    { value: "custom", label: "自定义" },
  ];
  /* 默认改成「每周」：每天一换看着勤快，实际上多半来不及看就被下一批顶掉了；
     每周一批才是能真正看完的节奏（三日 / 每月可随时在弹窗里改）。 */
  const DEFAULT_REVIEW_CADENCE = "week";
  const normReviewCadence = (value) =>
    REVIEW_CADENCE_OPTIONS.some((o) => o.value === value)
      ? value
      : DEFAULT_REVIEW_CADENCE;
  const DEFAULT_REVIEW_CADENCE_DAYS = 7;
  const normReviewCadenceDays = (value) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return DEFAULT_REVIEW_CADENCE_DAYS;
    return Math.min(365, Math.max(1, n));
  };
  /* 预设档位折算成天数：弹窗里的自定义数字框要跟着预设联动 ——
     点「每周」，框里就是 7；改成 14，就是「每 14 天」，
     不用用户自己在"每周"和"自定义"之间来回猜这两个词指的是不是一回事。 */
  const REVIEW_CADENCE_DAYS = { day: 1, "3d": 3, week: 7, month: 30 };
  const REVIEW_SCOPE_DAYS = { "1y": 365, "3y": 1095 };
  /* 「月-日」→ 一年中的第几天（按平年算，只用来比"同期"，
     闰年多出来的 2 月 29 日落到 3 月 1 日那天，不影响判断）。 */
  const MD_DAYS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const mdToDoy = (md) => {
    const m = Number(String(md).slice(0, 2));
    const d = Number(String(md).slice(3, 5));
    if (!m || !d || m > 12) return -1;
    return MD_DAYS[m - 1] + d;
  };

  /* 字符串 → 32 位无符号种子（FNV-1a）。
     用来把「哪一天 + 第几批」压成一个数字，喂给下面的可复现随机数。 */
  const reviewSeed = (text) => {
    let h = 2166136261;
    const s = String(text == null ? "" : text);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };
  /* mulberry32：短小、分布均匀、可复现。
     用它而不是 Math.random，是为了「同一天刷新多少次都是同一批」。 */
  const seededRandom = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  /* 用给定随机源做 Fisher–Yates。
     不要用 sort(() => rnd() - 0.5) 那种写法：比较器不满足传递性，
     不同引擎排出来的结果会飘，而且分布本身有偏。 */
  const seededShuffle = (arr, rnd) => {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = out[i];
      out[i] = out[j];
      out[j] = t;
    }
    return out;
  };

  /* ===================== 指标：定义归一化 ===================== */

  /* 关键词 / 排除词 / 分线词都是「一个输入框里写多个词」：
     空格、逗号（半角全角）、顿号、分号、竖线都当分隔符，用户怎么写都行。 */
  const metricKw = (raw) =>
    String(raw == null ? "" : raw)
      .split(/[\s,，、;；|]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  /* 指标定义归一化：任何一项缺失 / 写坏都回退到安全值，
     这样后面所有解析代码都不用再防 undefined（跟 normRecordScope 那套一个思路）。 */
  const normMetric = (raw) => {
    const m = raw && typeof raw === "object" ? raw : {};
    const s = (v) => String(v == null ? "" : v).trim();
    const oneOf = (list, v, dflt) =>
      list.some((o) => o.value === v) ? v : dflt;
    const dec = Math.round(Number(m.decimals));
    const target = s(m.target) === "" ? null : Number(m.target);
    /* 默认值：窗口里**没记录到**的那个桶用它补（null = 不补，老行为）。
       「连续天数」这类每天都有意义、断一天就该归零的数字最需要它 ——
       没记录的那天照样有点，折线不会断成一截一截。 */
    const dfltRaw = s(m.default) === "" ? null : Number(m.default);
    const dflt = dfltRaw !== null && Number.isFinite(dfltRaw) ? dfltRaw : null;
    return {
      name: s(m.name),
      unit: s(m.unit),
      color: safeColor(m.color) || DEFAULT_TYPE_COLOR,
      match: s(m.match),
      /* 绑定的记录类型（"" = 不限）。指标先按类型圈定记录，再在内容里找匹配词 ——
         类型是可选条件，不写就还是「全库找词」的老行为（老配置因此零迁移）。 */
      type: s(m.type),
      exclude: s(m.exclude),
      split: s(m.split),
      /* 数值类型默认「自动」：内容里带时长单位就按时长读，否则按普通数字读
         （少一个要用户做选择的控件；老配置里写死的 number / duration 照旧生效） */
      kind: oneOf(METRIC_KINDS, m.kind, "auto"),
      pick: oneOf(METRIC_PICKS, m.pick, "last"),
      scale: oneOf(METRIC_SCALES, m.scale, "day"),
      /* 桶内留空 = 跟随「取值」（解析时按 metric.bucket || metric.pick 处理） */
      bucket: METRIC_BUCKETS.some((o) => o.value === m.bucket) ? m.bucket : "",
      decimals: Number.isFinite(dec) ? Math.max(0, Math.min(4, dec)) : 1,
      target: target !== null && Number.isFinite(target) ? target : null,
      default: dflt,
      /* 参考线：打开后在折线图上画三条横向虚线 —— 最大值（顶）、平均值（中）、
         最小值（底），各带一个数值标签；与上面手填的「目标值」线并存。
         默认关（老配置没有这个键，读出来就是关，零迁移）。 */
      ref: m.ref === true || m.ref === "on" || m.ref === "true",
    };
  };

  /* 指标表归一化：丢掉没有名字的指标、彻底空的组。
     组名允许为空（用户正在输入的那一刻），只要有成员就留着。 */
  const normMetricGroups = (raw) => {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((g) => g && typeof g === "object")
      .map((g) => ({
        name: String(g.name == null ? "" : g.name).trim(),
        desc: typeof g.desc === "string" ? g.desc : "",
        /* 名称允许为空：解析时用匹配词里第一个词当显示名（见 _metrics），
           所以「只填了一个匹配词就保存」的指标不会被丢掉 */
        items: (Array.isArray(g.items) ? g.items : [])
          .map(normMetric)
          .filter((m) => m.name || metricKw(m.match).length),
      }))
      .filter((g) => g.name || g.items.length);
  };

  /* HTML 转义，用于把文本拼进 innerHTML */
  const escapeHtml = (value) =>
    String(value == null ? "" : value).replace(
      /[&<>"']/g,
      (c) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );

  /* 属性选择器内的取值转义：反斜杠、双引号，并把换行压成空格 */
  const cssAttrValue = (value) =>
    String(value == null ? "" : value)
      .replace(/[\r\n]+/g, " ")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');

  /* 颜色值白名单：只接受 #hex、rgb()/hsl() 与颜色关键字，避免任意文本拼进样式表 */
  const safeColor = (value) => {
    const s = String(value == null ? "" : value).trim();
    if (/^#[0-9a-f]{3,8}$/i.test(s)) return s;
    if (/^(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)$/i.test(s)) return s;
    if (/^[a-z]{3,20}$/i.test(s)) return s;
    return "";
  };

  /* ============================================================
   * 农历 / 节气 / 节日数据
   * ============================================================ */

  /* 农历压缩数据表（1900-2049），下标 = 年份 - 1900。
     位含义：
       低 4 位         闰月月份（0 表示当年无闰月）
       第 5 至 16 位   正月到十二月的大小月，1 为 30 天、0 为 29 天，由高位到低位排列
       第 17 位        闰月天数，1 为 30 天、0 为 29 天
     数据与轻语 getLunarDate 保持 1:1，因此农历部分的结果与轻语一致。 */
  const LUNAR_DATA = [
    0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2,
    0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977,
    0x04970, 0x0a4b0, 0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970,
    0x06566, 0x0d4a0, 0x0ea50, 0x06e95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950,
    0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557,
    0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5d0, 0x14573, 0x052d0, 0x0a9a8, 0x0e950, 0x06aa0,
    0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0,
    0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b5a0, 0x195a6,
    0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46, 0x0ab60, 0x09570,
    0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x055c0, 0x0ab60, 0x096d5, 0x092e0,
    0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5,
    0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930,
    0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530,
    0x05aa0, 0x076a3, 0x096d0, 0x04bd7, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45,
    0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0,
  ];

  /* 农历日名（初一至三十） */
  const LUNAR_DAY_NAMES = [
    "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
    "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
    "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
  ];

  /* 农历月名（正月起） */
  const LUNAR_MONTH_NAMES = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "冬", "腊"];

  /* 农历节日，键为「月-日」 */
  const LUNAR_HOLIDAYS = {
    "1-1": "春节", "1-15": "元宵节", "5-5": "端午节", "7-7": "七夕",
    "8-15": "中秋节", "9-9": "重阳节", "12-30": "除夕",
  };

  /* 公历节日，键为「月-日」，与轻语同一份列表 */
  const SOLAR_HOLIDAYS = {
    "1-1": "元旦", "2-14": "情人节", "3-8": "妇女节", "3-12": "植树节",
    "4-1": "愚人节", "5-1": "劳动节", "5-4": "青年节", "6-1": "儿童节",
    "7-1": "建党节", "8-1": "建军节", "9-10": "教师节", "10-1": "国庆节",
    "10-31": "万圣节", "12-24": "平安夜", "12-25": "圣诞节",
  };

  /* 二十四节气名，小寒起算 */
  const SOLAR_TERM_NAMES = [
    "小寒", "大寒", "立春", "雨水", "惊蛰", "春分", "清明", "谷雨",
    "立夏", "小满", "芒种", "夏至", "小暑", "大暑", "立秋", "处暑",
    "白露", "秋分", "寒露", "霜降", "立冬", "小雪", "大雪", "冬至",
  ];

  /* 节气近似算法的基准偏移（分钟），配合下面的 _solarTermDay 使用 */
  const SOLAR_TERM_INFO = [
    0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551, 218072, 240693,
    263343, 285989, 308563, 331033, 353350, 375494, 397447, 419210, 440795, 462224, 483532, 504758,
  ];

  /* 农历与节气可计算的年份范围，超出则不做展示 */
  const LUNAR_MIN_YEAR = 1900;
  const LUNAR_MAX_YEAR = 2049;

  /* ---- 侧栏「＋添加记录」选类型时的显示方式（设置 → 控制设置里可选） ----
     used   —— 仅用过的类型（默认，沿用旧版）：只显示记录里出现过的类型，
               一条记录都没有时退回配置类型；面板保持旧版的扁平芯片样式；
     config —— 仅配置类型：只显示类型管理里配置的类型，不补充记录里的其他类型；
     all    —— 全部类型：类型管理里配置的（内置预设 + 用户新增）全量显示，
               记录里出现过但未配置的类型作为补充段排在最后，按分组展示。
     默认保持旧版行为，是因为不少用户习惯「最近用过的就那几个」；
     想看全部类型名的用户可以在设置里自行切到后两档。 */
  const PICK_TYPE_MODE_OPTIONS = [
    { value: "used", label: "仅用过的类型（默认）" },
    { value: "config", label: "仅配置类型" },
    { value: "all", label: "全部类型" },
  ];
  const DEFAULT_PICK_TYPE_MODE = "used";
  const normPickTypeMode = (value) =>
    PICK_TYPE_MODE_OPTIONS.some((o) => o.value === value)
      ? value
      : DEFAULT_PICK_TYPE_MODE;

  /* 默认类型分组：首次使用时填入 settings.typeGroups；用户可在插件设置中自由增删、改色与排序 */
  const DEFAULT_TYPE_GROUPS = [
    {
      name: "固定",
      color: "#d9d9d9",
      desc: "必须要做的事情。比如吃饭、睡觉。",
      items: [
        { name: "固", color: "#d9d9d9" },
        { name: "固定", color: "#d9d9d9" },
      ],
    },
    {
      name: "成长",
      color: "#95de64",
      desc: "为个人成长而做的事情。比如学习、阅读、事业。",
      items: [
        { name: "增", color: "#95de64" },
        { name: "学习", color: "#95de64" },
        { name: "阅读", color: "#95de64" },
        { name: "事业", color: "#95de64" },
      ],
    },
    {
      name: "工作",
      color: "#fadb14",
      desc: "为了生活不得不做的。比如工作。（注：个人事业不应归类于此）",
      items: [{ name: "工作", color: "#fadb14" }],
    },
    {
      name: "荒废",
      color: "#ff4d4f",
      desc: "与成长无关的事情。不能单纯的将娱乐活动归于此类，比如有的人打游戏就是工作。",
      items: [
        { name: "荒废", color: "#ff4d4f" },
        { name: "废", color: "#ff4d4f" },
        { name: "娱乐", color: "#ff4d4f" },
        { name: "玩", color: "#ff4d4f" },
      ],
    },
    {
      name: "其他",
      color: "#36cfc9",
      desc: "其他未分类、或不知道怎么分类的事情，都可以先放到这里。你可以随时调整它们（从该类下删除，再在工作、增等类型下新增）。",
      items: [
        { name: "家庭", color: "#36cfc9" },
        { name: "家", color: "#36cfc9" },
        { name: "朋友", color: "#d4a373" },
        { name: "友", color: "#d4a373" },
      ],
    },
  ];
  /* 新建类型时按使用顺序取色 */
  const PALETTE = [
    "#4c8dff", "#2fbf71", "#00b8a9", "#ff5964",
    "#ffb020", "#7c6cff", "#ff7ac2", "#13c2c2",
    "#a0d911", "#ffc53d", "#36cbcb", "#f759ab",
  ];
  /* 未在用户配置中找到的类型使用的兜底色 */
  const DEFAULT_TYPE_COLOR = "#888888";

  /* 取色面板的「系统预设颜色」：前两行沿用 PALETTE（与新建类型的取色顺序同源，
     所以系统刚分配给某类型的颜色，在这儿一眼就能找到），第三行补灰阶 ——
     记录底色、中性配色都用得上，整屏全是彩块反而不好挑。 */
  const COLOR_PRESETS = PALETTE.concat([
    "#ffffff", "#d9d9d9", "#a6a6a6", "#737373", "#404040", "#000000",
  ]);
  /* 「最近使用颜色」最多记住几条 */
  const RECENT_COLOR_MAX = 12;
  /* 取色面板挂在 body 上定位，层级要盖过两个弹窗：类型管理 9999 / 设置 9990 */
  const CPICKER_Z = 10050;

  /* ============ 颜色换算（取色面板内部用） ============
     面板的编辑态保持 HSV + 透明度：拖饱和度/明度面板时色相对得上，
     若用 RGB 三通道来回换算，灰色区（s = 0）会把色相直接丢掉、滑块跳回红色。
     对外一律输出 CSS 颜色串 —— 完全不透明输出 6 位 hex（与老配置格式一致），
     带透明度才补 8 位 hex，老数据不需要迁移。 */

  /* 收进 0~1。写法上先判 > 0 再 min —— 这样传进来 NaN 时会落到 0，
     不会让 NaN 一路渗进 HSV 把颜色整成 "#NaNNaNNaN"。 */
  const clamp01 = (n) => (n > 0 ? Math.min(n, 1) : 0);

  /* "#abc" / "#aabbcc" / "#aabbccdd" / "rgb(1, 2, 3)" / "rgba(1,2,3,.5)" → {r,g,b,a}
     （a 为 0~1）。认不出来返回 null，由调用方退回兜底色。 */
  const parseColor = (value) => {
    const s = String(value == null ? "" : value).trim().toLowerCase();
    let m = s.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      let h = m[1];
      if (h.length === 3 || h.length === 4) h = h.replace(/./g, (c) => c + c);
      if (h.length !== 6 && h.length !== 8) return null;
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
      };
    }
    m = s.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const p = m[1].split(/[,\s/]+/).filter(Boolean);
      if (p.length < 3) return null;
      const num = (x, max) => {
        const n = parseFloat(x);
        return isNaN(n) ? 0 : Math.max(0, Math.min(max, n));
      };
      return {
        r: Math.round(num(p[0], 255)),
        g: Math.round(num(p[1], 255)),
        b: Math.round(num(p[2], 255)),
        a: p[3] === undefined ? 1 : clamp01(num(p[3], 1)),
      };
    }
    return null;
  };

  const toHex2 = (n) =>
    Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

  /* 手输的 RGB 分量兜底（超出 0~255 或写了小数都收进来） */
  const clamp255 = (n) => Math.max(0, Math.min(255, Math.round(n)));

  /* {r,g,b,a} → CSS 颜色串 */
  const rgbaToCss = ({ r, g, b, a }) => {
    const base = "#" + toHex2(r) + toHex2(g) + toHex2(b);
    return a >= 0.999 ? base : base + toHex2(a * 255);
  };

  const rgbToHsv = ({ r, g, b }) => {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    if (d) {
      if (max === rn) h = ((gn - bn) / d) % 6;
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h, s: max ? d / max : 0, v: max };
  };

  /* 六段色环，h 可超出 0~360（拖动时不做归一，避免端点跳色） */
  const hueSegment = (c, x, index) =>
    [
      [c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x],
    ][index % 6];

  const hsvToRgb = (h, s, v) => {
    const c = v * s;
    const hp = (((h % 360) + 360) % 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    const m = v - c;
    const seg = hueSegment(c, x, Math.floor(hp));
    return {
      r: Math.round((seg[0] + m) * 255),
      g: Math.round((seg[1] + m) * 255),
      b: Math.round((seg[2] + m) * 255),
    };
  };

  const rgbToHsl = ({ r, g, b }) => {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    const l = (max + min) / 2;
    let h = 0;
    if (d) {
      if (max === rn) h = ((gn - bn) / d) % 6;
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    /* d 为 0 时 s 恒为 0，分母（1 - |2l-1|）在纯黑/纯白处也是 0，靠 d 短路避开除零 */
    return { h, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l };
  };

  const hslToRgb = (h, s, l) => {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = (((h % 360) + 360) % 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    const m = l - c / 2;
    const seg = hueSegment(c, x, Math.floor(hp));
    return {
      r: Math.round((seg[0] + m) * 255),
      g: Math.round((seg[1] + m) * 255),
      b: Math.round((seg[2] + m) * 255),
    };
  };

  const pad2 = (n) => String(n).padStart(2, "0");

  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  };

  /* —— 多端同步的「确定性值」工具 ——
     块属性会随 .sy 文档进入思源同步：写进 Properties 的那一刻，
     这个值就成了「这份文档内容」的一部分。
     两台设备对同一个块各写一份**本机时钟**算出来的值时，
     思源的块级三方合并会判成「同一块被改成不同值」→ 没法自动合并
     → 整篇生成 Conflicted 文档。2026-12 的多端同步冲突就是这条链：
     手机端把同一批块写成 12:42:49，Windows 端写成 12:56:17，逐块对不上。

     所以这里立一条硬规矩：**凡是会跟着文档同步的属性值，
     都必须与本机时钟无关** —— 同一个块 + 同一份内容，
     在任何设备上都必须算出同一个字符串。
     下面两个函数就是这条规矩的落地：
       idPrefixDateTime  块 ID 前缀 → 块创建时刻（ID 随文档同步，处处相同）
       recordStamp       文档日期 + 记录时间 → 这条记录自身的发生时刻

     也正因如此，这里刻意**没有**「本机墙上时钟」的时间格式化器
     （原来有个 formatDateTime，已经删掉）：不是忘了写，是不能写。
     要时间戳就用上面这两个确定性版本。 */

  /* 块 ID（20261123131736-abcdefr）的前 14 位就是块创建时刻。
     思源生成 ID 用的是本机时区的墙上时钟，但 ID 本身会跟着文档同步，
     所以「从 ID 反推创建时刻」在所有设备上算出来完全一样 ——
     比「用本机当前时间」安全得多，后者正是多端冲突的头号来源。 */
  const idPrefixDateTime = (id) => {
    const s = String(id == null ? "" : id).slice(0, 14);
    if (!/^\d{14}$/.test(s)) return "";
    return (
      `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ` +
      `${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}`
    );
  };

  /* 这条记录自身的发生时刻：文档日期 + 记录时间，形如 2026-11-29 20:54:00。
     updated 属性用它当值：同一条记录在任何设备上都算出同一个字符串，
     两端写出来一模一样 → 合并时认不出差异 → 不会生成 Conflicted 文档。
     语义上也说得通：life-log 关心的本来就是「这件事发生在什么时候」，
     而不是「哪台设备在几点几分写的这行字」。 */
  const recordStamp = (date, time) => {
    const d = String(date == null ? "" : date).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return "";
    const m = String(time == null ? "" : time).trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return `${d} 00:00:00`;
    return `${d} ${pad2(Number(m[1]))}:${m[2]}:00`;
  };

  /* YYYYMMDD → YYYY-MM-DD */
  const compactDate = (s) => {
    const m = String(s || "").match(/^(\d{4})(\d{2})(\d{2})$/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
  };

  /* 从文本里提取日期，用于非日记文档（标题里带日期的情况）：
     支持 2026-09-11 / 2026/09/11 / 2026.09.11 / 2026_09_11 / 2026年09月11日 / 20260911。
     提取不到或日期非法时返回空串。 */
  const dateFromText = (raw) => {
    const s = String(raw == null ? "" : raw);
    let m = s.match(/(\d{4})\s*[年./_-]\s*(\d{1,2})\s*[月./_-]\s*(\d{1,2})/);
    if (!m) m = s.match(/(\d{4})(\d{2})(\d{2})(?!\d)/);
    if (!m) return "";
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return "";
    return `${m[1]}-${pad2(mo)}-${pad2(d)}`;
  };

  /* 同步冲突副本的标题形如：
       2026-12-05 (Conflicted 2026-12-05 23:20:24)
       2026-12-05（冲突 2026-12-05 23:20:24）
     这类文档是思源在块级三方合并失败后生成的**临时副本**，不是正常日记。
     插件对它们只读：可以显示记录，但绝不再往里写属性 / 追加内容，
     否则下一次同步会把副本里的分歧继续放大。 */
  const isConflictTitle = (title) => {
    const s = String(title == null ? "" : title);
    return (
      /* 不能用 \b：JS 的单词边界只认 ASCII 字母数字，「冲突」后面跟全角
         括号时 \b 不成立，中文命名的冲突副本会漏判。这里要求「冲突」后面
         只能是右括号或日期，避免把「（冲突记录）」这类正常标题误判；
         同时兼容两种括号与英文 Conflicted。 */
      /[（(]\s*(?:Conflicted(?![A-Za-z])|冲突(?=\s*(?:[)）]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})))/i.test(
        s
      ) ||
      /\bConflicted\s+\d{4}-\d{2}-\d{2}/i.test(s)
    );
  };

  /* 解析记录行文本；列表项先行去掉行首标记 */
  const parseLine = (raw) => {
    if (!raw) return null;
    const text = String(raw)
      .trim()
      .replace(/^(?:[*+\-]|\d+[.)])\s+/, "");
    const m = text.match(LINE_RE);
    if (!m) return null;
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (hh > 23 || mm > 59) return null;
    const type = m[3].trim();
    const content = m[4].trim();
    if (!type || !content) return null;
    return { hh: pad2(hh), mm: pad2(mm), time: `${pad2(hh)}:${pad2(mm)}`, type, content };
  };

  /* 宽松版解析：只要「时间 类型：」齐了就算类型已经确定，内容可以为空。
     着色用它 —— 类型名敲定的那一刻就能给出正确的颜色；
     等内容也写完才上色的话，中间那段只能先挂一个「未配置类型」的兜底灰，
     等属性落库再变，看起来就是跳一下。落库仍然走严格的 parseLine。 */
  const parseTypePrefix = (raw) => {
    if (!raw) return null;
    const text = String(raw)
      .trim()
      .replace(/^(?:[*+\-]|\d+[.)])\s+/, "");
    const m = text.match(LINE_TYPED_RE);
    if (!m) return null;
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (hh > 23 || mm > 59) return null;
    const type = m[3].trim();
    if (!type) return null;
    return { hh: pad2(hh), mm: pad2(mm), time: `${pad2(hh)}:${pad2(mm)}`, type };
  };

  module.exports = class TimeTrail extends Plugin {
    constructor(options) {
      super(options);
      /* 每个文档一个串行队列，避免属性读写相互穿插 */
      this._serialQueues = new Map();
      /* 间隔属性同步的防抖定时器（key = 文档 ID）与补写进行中的标记 */
      this._intervalSyncTimers = new Map();
      this._intervalBackfilling = false;
      /* 间隔运行时缓存：文档 ID → Map(块 ID → 间隔文案)。
         思源重渲染会把 DOM 上的 data-tt-interval 冲掉，
         这里保留一份，重渲染时直接重贴，不必再查库。 */
      this._intervalViewCache = new Map();
      this._intervalPaintTimers = new Map();
      /* 时间戳归一化进行中的标记 */
      this._normalizing = false;
      /* 文档元信息缓存：id → { date, daily, box, title, conflict } */
      this._docMeta = new Map();
      this._observers = [];
      this._boundEditors = new WeakSet();
      this._watching = false;
      /* LifeLog Dock 视图状态 */
      this._lifeLogDockEl = null;
      this._lifelogDockCache = null;
      this._lifelogDockCacheTime = 0;
      /* 记录数据变化后的重绘节流句柄（见 _notifyRecordsChanged） */
      this._recordsRefreshTimer = null;
      /* 光标还停在某些行上时挂起的侧栏刷新：等他移开再补（见 _flushPendingRefreshes） */
      this._pendingRefreshParas = new Set();
      /* 等停手后再统一上色 / 落库的段落（见 _watchEditors 里的防抖） */
      this._typingParas = new Set();
      this._onSelectionChange = null;
      this._lifelogDockDateFilter = null;
      /* 日历区默认折叠，保持原有周历条样式；展开后按 _lifelogDockCalAnchor 显示整月 */
      this._lifelogDockCalExpanded = false;
      this._lifelogDockCalAnchor = new Date();
      /* 展开收起的过渡序号，用于丢弃被新一次切换顶掉的收尾回调 */
      this._lifelogDockCalAnimToken = 0;
      this._lifelogDockStatsPeriod = "week";
      this._lifelogDockStatsAnchor = new Date();
      /* 日历标签页当前视图：month = 月历（默认），week / three / day = 时间轴视图。
         四个段位都接上了，清单见模块常量 CAL_TAB_VIEWS。 */
      this._calTabView = "month";
      /* 时间轴视图的「焦点日」：周 / 三日 / 日 都看它所在的那个窗口。
         null 表示还没定过，用的时候按今天算。 */
      this._calTabAnchor = null;
      /* 月视图自己停在的月份（滚动只会改它，不会动焦点日）。null = 跟焦点日走，
         见 _calMonthAnchor()。 */
      this._calTabMonth = null;
      /* 日历标签页的类型筛选：空集合 = 全部类型（默认）。只作用于日历标签页，
         Dock 那套月历不跟着变，否则会出现「月历筛了、下面的列表没筛」的错位。 */
      this._calTabTypeFilter = new Set();
      /* 「只看任务」开关：打开后日历只留下任务类型的记录。
         它和上面的类型筛选是**与**关系（先过任务、再过类型），
         空集合那套「全部」语义不变。只活在内存里 —— 和类型筛选同款，
         重启后回到「全部」，不把临时视角写进配置。 */
      this._calTabTaskOnly = false;
      /* 当天列表弹窗当前开着哪一天（"" = 没开）。
         勾选任务会触发整页重绘、容器被换掉，靠它把弹窗原样恢复。 */
      this._calTabDayModalKey = "";
      /* _taskTypes() 的归一化缓存：{ src: 原始数组, list: 归一化结果 } */
      this._taskTypeCache = null;
      /* 类型筛选面板是否开着 —— 重绘后据此恢复，否则勾一个就被关掉 */
      this._calTabTypeMenuOpen = false;
      /* 指标段位（指标）：看多长一段（近 N 天，见 METRIC_SCOPES；"0" = 全部）、
         以及用户在卡片上临时切过的尺度（指标名 → day/week/month）。
         都只活在内存里：这是"当下想怎么看"，不是需要长期记住的偏好。 */
      this._calTabMetricScope = METRIC_SCOPE_DEFAULT;
      this._calTabMetricScale = {};
      /* 指标窗口的锚点（窗口的**右端**）：null = 跟今天走（默认）。
         顶栏的翻页挪的就是它 —— 按一次挪一个「查看范围」的步长，
         到了今天就到尽头，再往后按不动；「今天」把它清回 null。 */
      this._calTabMetricAnchor = null;
      /* 工作台「类型时间轴」单独看的那一天（点热力图上某一格进来的）。
         null = 跟着上面那张「过去一年」的右端走（默认就是今天）——
         翻页时整条时间轴跟着窗口挪，点了某一天才钉住不动，点「×」回到右端。 */
      this._calTabBoardDay = null;
      /* 工作台当前看的是哪个页内分类（习惯 / 记录 / 类型 / 指标），见 BOARD_TABS。
         只活在内存里 —— 切分类是最频繁的交互，不写盘；
         重开标签页从默认分类开始。 */
      this._calTabBoardTab = BOARD_TAB_DEFAULT;
      /* 工作台各张卡自己的周期与锚点（类型时长汇总 / 类型时间轴），默认值见
         BOARD_CARD_PERIOD_DEFAULT。与统计视图「时长统计」那套局部周期同款：
           period = "board"（跟工作台那段滚动的一年）/ "day" / "week" / "month" / "year"；
           anchor = null 时跟着工作台窗口的右端，卡上翻过页才钉住自己那一段。
          时间轴那张只给日 / 周 / 月三档（它天生是单日的图）。 */
      this._calTabBoardDurPeriod = BOARD_CARD_PERIOD_DEFAULT.dur;
      this._calTabBoardDurAnchor = null;
      this._calTabBoardTlPeriod = BOARD_CARD_PERIOD_DEFAULT.tl;
      this._calTabBoardTlAnchor = null;
      /* 回顾的「换一批」序号，以及它所属的周期 key（换周期自动归零）。
         只活在内存里：换批是"随手再抽一次"，不必写进配置；
         真正要记住的是周期 / 条数 / 范围，那几个在 data 里。 */
      this._reviewRound = 0;
      this._reviewRoundDay = "";
      /* 指标管理弹窗（挂在 body 上，卸载时要收掉，同类型管理） */
      this._metricModal = null;
      /* 指标改动攒着一起落盘（同 _typesDirty 那套防抖） */
      this._metricsDirty = false;
      this._metricsTimer = null;
      /* 表格视图里被收起的那几天（存日期键）。只活在内存里：
         切月 / 重绘都保留，重启插件回到全展开 —— 折叠是「当下想少看点」，
         不是什么需要长期记住的偏好。 */
      this._calTabTableCollapsed = new Set();
      /* 侧栏「清单」视图里被展开的那几天（存日期键）。默认全部折叠：
         清单是"一眼扫完一天"的视图，一天几十条全铺开会把其它日期挤到很下面。
         只活在内存里，切页 / 重绘都保留。 */
      this._dockListExpanded = new Set();
      /* 表格视图工具行（搜索 + 筛选）的状态，同样只活在内存里：
         搜索词（空串 = 没在搜）、时间范围筛选（"" = 全部 /
         "today" / "week" / "month"）、筛选面板开合 —— 重绘后都据此恢复。 */
      this._calTabTableSearch = "";
      /* 图谱视图里展开的日期节点与类型节点（Set）。
         日期键形如 day:2026-12-05，类型键同时带日期与分组，
         所以同一种类型在不同日期下互不影响。只活在内存里。 */
      this._calTabMapExpanded = new Set();
      /* 图谱自己的单日筛选（空串 = 全月）。顶部工具栏的类型筛选仍复用
         _calTabTypeFilter，不再另造一套；这样切回月历 / 表格时口径一致。 */
      this._calTabMapDateKey = "";
      /* 图谱的排列方式：type = 按类型分组后展开（默认，先看类型汇总再点开记录）；
         time = 按当天时间顺序逐条展开。两种都是同一份记录，只换读法。 */
      this._calTabMapLayout = "type";
      /* 图谱筛选条当前展开的是哪一个下拉："" / "date" / "type" / "custom"。
         只活在内存里；点外部、选完日期或重置时收起。 */
      this._calTabMapMenu = "";
      /* 年月选择器展开时记着正在挑的年份（0 = 未展开）。
         它只是在选目标年月，还没真正切换图谱；点月份后才改 _calTabMonth。 */
      this._calTabMapMonthPick = 0;
      /* 图谱「自定义筛选」：日期区间 / 关键词 / 时段 / 任务状态。
         全部为空 = 不启用；日期区间限定在正在看的这个月内。 */
      this._calTabMapCustom = Object.assign({}, CAL_MAP_CUSTOM_DEFAULT);
      /* 关键词输入触发的重绘要把焦点和光标还给输入框，只对该次重绘生效。 */
      this._calTabMapKwFocus = false;
      this._calTabMapKwTimer = null;
      /* 每进一个新月份，自动展开最近有记录的那一天；同一月份里用户收起后
         不再反复弹开。 */
      this._calTabMapSeenMonth = "";
      this._calTabTableTimeFilter = "";
      this._calTabTableFilterOpen = false;
      /* 回顾里被展开全文的那几条（按记录 id 存）。只活在内存里：
         换一批 / 重绘都保留，重启插件回到默认的三行摘要。
         侧栏与工作台共用这一份 —— 同一批数据换个入口看，展开状态没道理各记一份。 */
      this._reviewExpanded = new Set();
      /* 用户手动收起过的条目（默认展开时才用得上）。与上面那个集合互斥：
         两个都记，才能分清"没点过、按默认走"和"点过、要跟默认相反"。 */
      this._reviewCollapsed = new Set();
      /* 习惯「范围」的自绘日历弹层：哪个日期字段开着（"" = 都关着）、
         弹层正在浏览的月份（Date，1 号）—— 重绘后据此恢复。 */
      this._calTabHabitRangePick = "";
      this._calTabHabitRangeView = null;
      /* 上面那套自绘日历当前在改「谁的」范围："" = 顶部那对全局日期，
         否则是习惯名（卡片上的查看窗口设置条共用同一份日历）。 */
      this._calTabHabitRangeScope = "";
      /* 习惯卡上「查看窗口」设置条：开着的那个习惯名（"" = 都关着）。
         就地展开、不做浮层 —— 卡片网格会裁掉溢出的浮层。 */
      this._calTabHabitViewOpen = "";
      /* 习惯关系图（前置习惯）：编辑模式开关、正在编辑的那个习惯名。
         展开 / 收起落盘（habitChainOpen），编辑态只活在内存里 ——
         下次进来是「看图」，不该一打开就满屏可点。 */
      this._calTabChainEdit = false;
      this._calTabChainPick = "";
      /* 搜索输入触发的重绘要把焦点还给输入框（见 _paintCalendarTab），
         这个标记只在该次重绘里有效 */
      this._calTabSearchFocus = false;
      this._calTabSearchTimer = null;
      /* 收起表格筛选面板用的文档级监听（卸载时要摘掉） */
      this._calTabTableFilterDocClick = null;
      /* 收起筛选面板用的文档级监听（卸载时要摘掉） */
      this._calTabTypesDocClick = null;
      /* 收起图谱筛选下拉用的文档级监听（卸载时要摘掉） */
      this._calTabMapMenuDocClick = null;
      /* 「创建的文档」这份数据的缓存；换数据源时整体作废 */
      this._calDocsCache = null;
      this._calDocsCacheTime = 0;
      /* 文档图标 → 颜色 的缓存。取色要读 canvas 像素，同一个图标只算一次；
         连「算不出来」也缓存成空串，免得每次重绘都白跑一遍。 */
      this._calIconColors = new Map();
      /* 正在编辑的那条记录的 id（右键弹出的修改窗持有），空 = 没在编辑 */
      this._calEditId = "";
      this._dockConfigMounted = false;
      /* 有攒下未落盘的类型改动。类型编辑只改内存，关窗或插件卸载时才落盘 ——
         写 petal 文件会被思源侦测到并重载插件，编辑期间写盘会把弹窗直接打断。 */
      this._typesDirty = false;
      /* 挂在 body 上的「设置」弹窗（左侧导航 + 右侧内容），卸载时需手动回收 */
      this._settingsModal = null;
      /* 回顾单项设置弹窗的关闭函数：卸载时要连文档级监听一起摘掉，
         只 remove() 节点会留下还在指向旧实例的 ESC / 拖拽监听 */
      this._reviewSettingsClose = null;
    }

    async onload() {
      this.data = await this.loadData(DATA_KEY).catch(() => ({}));
      if (!this.data || typeof this.data !== "object") this.data = {};
      /* 默认值版本：4
         第 2 版把一批开关的默认值统一挪到「推荐档」：
           记录底色        0%（关闭） → 3%
           Dock 侧边栏显示 关 → 开
           内容颜色        关 → 开
           展示类型        关 → 开
           时间图标        关 → 开
           回顾默认展开全文 关 → 开
         第 3 版把回顾周期从「每天」改成「每周」（原来的推荐值）。
         第 4 版把「间隔属性」默认关掉 —— 它是按**邻近日记条目**现算的派生值，
         两台设备离线期间看到的条目不同，算出来必然不同；一旦写进块属性，
         同步就会判成「同一块改成不同值」并生成 Conflicted 副本。
         间隔照常显示（改为运行时计算），只是不再写进会同步的文档。
         这几项老配置里存的就是旧的默认值（关），事后看不出「用户主动关过」
         和「从没碰过」，所以用版本号整体迁移一次；迁移之后用户再动就只影响
         自己，不会被下一次升级覆盖回去。 */
      if (typeof this.data.defaultsVersion !== "number") {
        this.data.defaultsVersion = 1;
      }
      if (this.data.defaultsVersion < DEFAULTS_VERSION) {
        if (this.data.defaultsVersion < 2) {
          this.data.markBgOpacity = DEFAULT_MARK_BG_OPACITY;
          this.data.dockVisible = true;
          this.data.calTextColor = true;
          this.data.calShowType = true;
          this.data.calShowIcon = true;
          this.data.reviewExpandDefault = true;
        }
        if (this.data.defaultsVersion < 3) {
          this.data.reviewCadence = DEFAULT_REVIEW_CADENCE;
        }
        if (this.data.defaultsVersion < 4) {
          this.data.intervalAttrs = false;
        }
        this.data.defaultsVersion = DEFAULTS_VERSION;
        /* 落盘放到 onload 末尾统一做：这里的 this.data 还有几处没归一化完
           （类型表、指标表），提前写会把中间态存进磁盘。 */
        this._defaultsMigrated = true;
        console.warn(`${NAME}：已把一批开关的默认值升级到推荐档`);
      }
      /* 用户自定义类型分组：只在确实读不到类型表（首次使用）时，用内置默认分组兜底。
         这里刻意不写盘 —— 启动阶段若读到的数据异常为空，写盘会把磁盘上的用户配置
         直接覆盖掉；宁可只在内存里兜底，等用户真正编辑时再落盘。 */
      if (!Array.isArray(this.data.typeGroups) || this.data.typeGroups.length === 0) {
        this.data.typeGroups = DEFAULT_TYPE_GROUPS.map((g) => ({
          name: g.name,
          color: g.color,
          desc: g.desc,
          items: g.items.map((i) => ({ ...i })),
        }));
        console.warn(`${NAME}：没有读到已保存的类型表，本次先按内置默认类型显示`);
      }
      this.data.typeGroups = this.data.typeGroups
        .filter((g) => g && typeof g.name === "string")
        .map((g) => ({
          name: g.name,
          color: typeof g.color === "string" && g.color ? g.color : DEFAULT_TYPE_COLOR,
          desc: typeof g.desc === "string" ? g.desc : "",
          items: (g.items || [])
            .filter((i) => i && typeof i.name === "string" && i.name)
            .map((i) => ({
              name: i.name,
              color: typeof i.color === "string" && i.color ? i.color : (g.color || DEFAULT_TYPE_COLOR),
              /* 统计口径：老配置里没有这一项，一律补成「普通」 */
              stat: normTypeStat(i.stat),
            })),
        }));
      /* 指标表：没有就是空数组。刻意不给内置兜底 —— 凭空塞几个指标进去，
         用户会以为插件在乱翻他的记录内容；想建的人自己到指标设置里加即可。 */
      this.data.metricGroups = normMetricGroups(this.data.metricGroups);
      /* 旧字段清理：types 已迁移完成，dockEnabled 对应的启用开关也已移除 */
      delete this.data.types;
      delete this.data.dockEnabled;
      /* Dock 栏紧凑模式：默认 false */
      if (typeof this.data.dockCompact !== "boolean") {
        this.data.dockCompact = false;
      }
      /* 块属性名中段：默认 lifelog，用户的输入一律先规范化再落库 */
      this.data.attrPrefix = normAttrPrefix(this.data.attrPrefix);
      /* 记录范围：默认「仅日记」，与旧行为一致；放开档位由用户自行选择 */
      this.data.recordScope = normRecordScope(this.data.recordScope);
      /* 时间计算模式：默认结束模式，只接受候选档位 */
      this.data.timeCalcMode = normTimeMode(this.data.timeCalcMode);
      /* 添加记录时的类型列表显示方式：默认「仅用过的类型」（沿用旧版行为与旧版扁平样式）。
         这个设置刚加上时默认档曾经不是它，试验期间可能已经把旧默认值写进了 data；
         所以用一个版本号做一次性校正 —— 没写过这个号就回到默认档；
         之后用户自己在设置里选了哪一档，就只认他选的，不再被升级覆盖。 */
      if (this.data.pickTypeModeVersion !== 1) {
        this.data.pickTypeMode = DEFAULT_PICK_TYPE_MODE;
        this.data.pickTypeModeVersion = 1;
        this._defaultsMigrated = true;
      } else {
        this.data.pickTypeMode = normPickTypeMode(this.data.pickTypeMode);
      }
      /* 间隔属性：默认关 —— 间隔是「相邻记录」算出来的派生值，
         不是这条记录自身的事实。写进块属性后会随文档同步，
         两端离线期间看到的邻条不同，算出的值就不同，同步必判冲突。
         显示不再依赖它（见 _syncIntervalAttrs / INTERVAL_VIEW_ATTR），
         只有明确需要旧块属性的主题 / 片段才手动打开。
         老配置里这一项叫 tomatoIdeaAttrs，统一按「关」处理。 */
      if (typeof this.data.intervalAttrs !== "boolean") {
        this.data.intervalAttrs = false;
      }
      delete this.data.tomatoIdeaAttrs;
      /* 间隔显示：默认开 —— 装上直接在块上看到间隔，不必再自己装一段 CSS 代码片段
         （原「记录间隔显示片段 v5」的功能已收进插件，见 _ensureIntervalStyle）。
         它只管「显示」，与「间隔属性」解耦：关掉显示不会影响记录本身，
         兼容开关打开时旧属性仍会写入；默认两者互不依赖。 */
      if (typeof this.data.intervalBadge !== "boolean") {
        this.data.intervalBadge = true;
      }
      /* 日历数据源：默认 LifeLog 记录，与旧行为一致；旧配置里没这项时补上 */
      this.data.calendarSource = normCalSource(this.data.calendarSource);
      /* 任务类型：默认空（= 不把任何类型当任务，日历与旧版一致） */
      this.data.taskTypes = normTaskTypes(this.data.taskTypes);
      /* 时间轴每小时基础高度（缩放基准）：默认 40px。
         统一夹到档位上，读的时候才不会出现「配置里是 43、设置里显示 40」。 */
      this.data.tlHourH = this._tlBaseHFrom(this.data.tlHourH);
      /* 下划线线宽：默认 0.75px，只接受候选档位 */
      this.data.markLineWidth = normLineWidth(this.data.markLineWidth);
      /* 记录行底色：默认 3%（推荐档），可选「关闭」到 10% */
      this.data.markBgOpacity = normBgOpacity(this.data.markBgOpacity);
      /* 回顾：默认开、每周一批、3 条、池子取全部历史。
         默认开是有意的 —— 默认值越"能用"，越少人要去设置里翻；
         不想要的人到设置里关掉即可，那一页会留一张说明卡指回设置。 */
      if (typeof this.data.reviewOn !== "boolean") this.data.reviewOn = true;
      this.data.reviewCount = normReviewCount(this.data.reviewCount);
      this.data.reviewScope = normReviewScope(this.data.reviewScope);
      this.data.reviewCadence = normReviewCadence(this.data.reviewCadence);
      this.data.reviewCadenceDays = normReviewCadenceDays(this.data.reviewCadenceDays);
      this.data.reviewScopeDays = normReviewScopeDays(this.data.reviewScopeDays);
      /* 回顾正文默认展开全文：默认开（老配置没这个字段就按开处理） */
      if (typeof this.data.reviewExpandDefault !== "boolean") {
        this.data.reviewExpandDefault = true;
      }
      /* Dock 侧边栏显示：默认开（老配置没这个字段就按开处理） */
      if (typeof this.data.dockVisible !== "boolean") {
        this.data.dockVisible = true;
      }
      /* 时间轴视图的三个显示开关：默认全开（老配置没这三项就按开处理） */
      if (typeof this.data.calTextColor !== "boolean") this.data.calTextColor = true;
      if (typeof this.data.calShowType !== "boolean") this.data.calShowType = true;
      if (typeof this.data.calShowIcon !== "boolean") this.data.calShowIcon = true;
      /* 统计页两张卡的折叠状态：
         两张都默认折叠 —— 侧栏本来就窄，统计页一打开先给人看主卡
         （这段时间记了多久），下面两张想看哪张点哪张；
         折叠时标题行右侧仍报一句结论，信息没丢。
         老配置里没有这两个字段，就按上面的默认来。 */
      if (typeof this.data.lifelogStatsShareOpen !== "boolean")
        this.data.lifelogStatsShareOpen = false;
      if (typeof this.data.lifelogStatsTreeOpen !== "boolean") {
        this.data.lifelogStatsTreeOpen = false;
      }
      /* 生成「块属性 到 --tt-c」的样式映射 */
      this._ensureMarkStyle();
      /* 生成间隔角标样式（把记录间隔贴到正文右侧；纯 CSS，零逐块开销） */
      this._ensureIntervalStyle();

      /* 旧版会把 interval 写进块属性；现在默认不再写。
         已存在的历史 interval 值保持原样（不主动删 —— 删也是一次写入，
         而且可能有用户的主题还在读它）；这里只负责把界面上的显示切到
         运行时计算，不再产生新的派生值。 */

      /* 时间戳归一化：把历史上用「本机墙上时钟」写下的 updated 换成确定性值。
         多端同步冲突的历史包袱（手机端 12:42:49 / Windows 端 12:56:17）
         靠这一步一次性抹平 —— 换成记录自身的发生时刻之后，
         两台设备算出来完全一样，各自写一次就把分歧抹平。
         幂等：已经一致的值一个字节都不写，所以每次启动都跑也无妨
         （不设「已处理」开关，免得开关本身写进 data.json 又变成新的分歧源）。 */
      setTimeout(() => {
        this._normalizeStampAttrs().catch((e) =>
          console.warn(`${NAME}：归一化记录时间戳失败`, e)
        );
      }, 8000);

      /* Ctrl+Alt+N：打开（已开着则聚焦到）日历标签页，跟顶栏那枚日历图标同一个入口。
         为什么用命令而不是 Dock 的 hotkey —— Dock 的快捷键语义固定是「开关那个侧栏面板」，
         唤不出主区域的标签页，所以这个键只能走 addCommand；
         面板自己那个键（Ctrl+Alt+O）在下面 addDock 的 config 里。
         原先这里还注册过「打开今日日记」「扫描并打标」，已撤掉；
         对应实现 _openDailyNote / scanAndTag 仍留在类里，需要时再加回来即可。 */
      this.addCommand({
        langKey: "打开轻迹",
        hotkey: TAB_HOTKEY,
        callback: () => this._openCalendarTab(),
      });

      /* 日历标签页：注册 tab 类型。
         Dock 头部工具区的日历图标走 _openCalendarTab() → openTab，
         打开后思源会在主区域建一个 tab，渲染交给 _renderCalendarTab。 */
      const plugin = this;
      this.addTab({
        type: CAL_TAB_TYPE,
        init() {
          const tab = this;
          tab.render = (optContainer) =>
            plugin._renderCalendarTab(optContainer || tab.element);
          /* 兜底先渲染一次：个别版本不主动调 render */
          plugin._renderCalendarTab(tab.element);
        },
      });

      /* 侧栏 Dock：1:1 复刻「轻语」LifeLog 侧边栏视图
         （记录 / 清单 / 统计 / 回顾 四个页签 + 周历筛选 + 时间轴 + 悬浮添加 + 类型选择弹层）。
         注册之前先把存档里的标题 / 快捷键校正过来 —— addDock 一跑，config
         就被存档整份覆盖了，那时候再改就晚了。 */
      this._syncDockMeta();
      this.dock = this.addDock({
        type: DOCK_TYPE,
        config: {
          position: "RightBottom",
          size: { width: 820, height: 0 },
          icon: "iconSpreadEven",
          /* 标题与快捷键都走常量；存档里的旧值由 _syncDockMeta() 在注册前校正，
             否则这里写什么都会被本地存储里的历史配置盖掉。
             这个 hotkey 就是「设置 → 快捷键」里「轻迹」那一行的 Ctrl+Alt+O，
             按下去展开 / 收起本面板；打开标签页的那个键在 onload 的命令里，别搞混。 */
          title: DOCK_TITLE,
          hotkey: DOCK_HOTKEY,
        },
        data: {},
        init: (dock) => this._initLifeLogDock(dock),
        update: () => {
          /* 布局刷新 / Dock 重新显示时按缓存刷新数据 */
          if (this._lifeLogDockEl) this._refreshLifeLogDockContent();
        },
        destroy: () => {
          this._lifeLogDockEl = null;
          this.notebookCddl = null;
          /* 这里不销毁气泡节点 —— 它是全局单例，日历标签页也在用它。
             真正需要清理的时机只有插件卸载（onunload）。 */
        },
      });
    }

    onLayoutReady() {
      this._refreshNotebooks();
      this._watchEditors();

      /* 顶栏图标：日历的入口，与轻语同款 —— **点一下才打开**（已开着则聚焦到它），
         不做启动自动打开：那会把你正在看的文档挤掉、把日历抢到前台。
         图标用思源内置的日历图标，跟标签页自己那枚保持一致。 */
      try {
        this.addTopBar({
          icon: "iconCalendar",
          title: `${NAME}日历`,
          position: "right",
          callback: () => this._openCalendarTab(),
        });
      } catch (e) {
        console.warn(`${NAME}：顶栏按钮注册失败`, e);
      }

      /* Dock 侧边栏显示：默认开启。
         用户把开关关掉时，启动时把侧栏的 LifeLog 入口（dock 栏按钮 + 面板）藏起来，
         免得每次重载都多出一个未必用得到的侧栏图标。
         注：addDock 返回的是描述对象（{id,config,model}），没有 show/hide 方法，
         所以这里走 DOM 控制，而不是 this.dock.hide()。 */
      this._applyDockVisibility();

      /* 默认值迁移的落盘：放在 onload 最后一步，此时 data 已经全部归一化完，
         写进去的就是干净的最终状态，下次启动不必再迁一次。 */
      if (this._defaultsMigrated) {
        this._defaultsMigrated = false;
        this.saveData(DATA_KEY, this.data).catch((e) =>
          console.warn(`${NAME}：默认值迁移落盘失败`, e)
        );
      }
    }

    onunload() {
      this._observers.forEach((obs) => {
        try {
          obs.disconnect();
        } catch (e) {}
      });
      this._observers = [];
      /* 移除动态注入的标记样式 */
      const markStyle = document.getElementById(MARK_STYLE_ID);
      if (markStyle && markStyle.parentNode) {
        markStyle.parentNode.removeChild(markStyle);
      }
      /* 移除动态注入的间隔角标样式（同理由插件注入，卸载时一并撤掉） */
      const intervalStyle = document.getElementById(INTERVAL_STYLE_ID);
      if (intervalStyle && intervalStyle.parentNode) {
        intervalStyle.parentNode.removeChild(intervalStyle);
      }
      /* 移除下拉的全局外部点击监听 */
      if (this._cddlDocClick) {
        document.removeEventListener("click", this._cddlDocClick);
        this._cddlDocClick = null;
      }
      /* 移除挂在 body 上的悬浮提示气泡 */
      this._destroyDockTooltip();
      /* 关掉还开着的类型管理弹窗：它挂在 body 上，不随插件卸载被回收，
         重载后会留下一个对着废弃实例操作的僵尸窗口 */
      if (this._typesModal) {
        this._typesModal.remove();
        this._typesModal = null;
      }
      /* 指标管理弹窗同理（也挂在 body 上） */
      if (this._metricModal) {
        this._metricModal.remove();
        this._metricModal = null;
      }
      /* 回顾设置弹窗同样挂在 body 上，不回收会在插件重载后留下僵尸窗口；
         走 close(true) 是为了把 mousemove / mouseup / keydown 一并摘掉 */
      if (this._reviewSettingsClose) {
        try {
          this._reviewSettingsClose(true);
        } catch (e) {}
      } else if (this._reviewSettingsModal) {
        this._reviewSettingsModal.remove();
        this._reviewSettingsModal = null;
      }
      /* 同理回收「设置」弹窗（同样挂在 body 上） */
      if (this._settingsModal) {
        this._settingsModal.remove();
        this._settingsModal = null;
      }
      /* 把攒着没写的类型改动补一次落盘 */
      this._flushTypes();
      /* 指标那笔同样补一次，并清掉还没到点的落盘定时器 */
      if (this._metricsTimer) {
        clearTimeout(this._metricsTimer);
        this._metricsTimer = null;
      }
      this._flushMetrics();
      /* 取消还没到点的重绘，避免卸载后回调再动 DOM */
      if (this._recordsRefreshTimer) {
        clearTimeout(this._recordsRefreshTimer);
        this._recordsRefreshTimer = null;
      }
      /* 间隔属性同步的防抖定时器一并清掉 */
      this._intervalSyncTimers.forEach((t) => {
        try {
          clearTimeout(t);
        } catch (e) {}
      });
      this._intervalSyncTimers.clear();
      /* 间隔重贴的防抖定时器与运行时缓存 */
      this._intervalPaintTimers.forEach((t) => {
        try {
          clearTimeout(t);
        } catch (e) {}
      });
      this._intervalPaintTimers.clear();
      if (this._intervalViewCache) this._intervalViewCache.clear();
      /* 摘掉光标监听 */
      if (this._onSelectionChange) {
        document.removeEventListener("selectionchange", this._onSelectionChange);
        this._onSelectionChange = null;
      }
      if (this._pendingRefreshParas) this._pendingRefreshParas.clear();
      if (this._typingParas) this._typingParas.clear();
      /* 摘掉筛选面板的「点外部收起」监听 */
      if (this._calTabTypesDocClick) {
        document.removeEventListener("click", this._calTabTypesDocClick);
        this._calTabTypesDocClick = null;
      }
      /* 摘掉图谱筛选下拉的「点外部收起」监听 */
      if (this._calTabMapMenuDocClick) {
        document.removeEventListener("click", this._calTabMapMenuDocClick);
        this._calTabMapMenuDocClick = null;
      }
      /* 摘掉表格筛选面板的「点外部收起」监听，顺手清掉搜索的防抖定时器 */
      if (this._calTabTableFilterDocClick) {
        document.removeEventListener("click", this._calTabTableFilterDocClick);
        this._calTabTableFilterDocClick = null;
      }
      /* 摘掉「范围」自绘日历的「点外部收起」监听 */
      if (this._calTabRangeDocClick) {
        document.removeEventListener("click", this._calTabRangeDocClick);
        this._calTabRangeDocClick = null;
      }
      if (this._calTabSearchTimer) {
        clearTimeout(this._calTabSearchTimer);
        this._calTabSearchTimer = null;
      }
      if (this._calTabMapKwTimer) {
        clearTimeout(this._calTabMapKwTimer);
        this._calTabMapKwTimer = null;
      }
      /* 移动端收起侧栏后延迟隐藏遮罩的定时器 */
      if (this._mobileMaskTimer) {
        clearTimeout(this._mobileMaskTimer);
        this._mobileMaskTimer = 0;
      }
    }

    /* ===================== 请求封装 ===================== */

    /* 统一内核请求：优先 fetchPost（自动带 Token），失败时回落到同源 fetch */
    async _request(url, payload = {}) {
      let resp = null;
      if (typeof fetchPost === "function") {
        try {
          resp = await new Promise((resolve, reject) => {
            fetchPost(url, payload, (data) =>
              data ? resolve(data) : reject(new Error("响应为空"))
            );
          });
        } catch (e) {
          resp = null;
        }
      }
      if (!resp) {
        const raw = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload),
        });
        resp = await raw.json();
      }
      if (!resp || resp.code !== 0) {
        throw new Error((resp && resp.msg) || "接口调用失败");
      }
      return resp;
    }

    /* ===================== Dock 渲染 ===================== */

    /* 把设置内容按「分组 + 行」结构渲染进给定的容器元素
       （设置弹窗右侧内容容器；Dock 设置页已移除，仅此一处复用）。 */
    _mountSettingsPanel(container) {
      if (!container) return;
      container.innerHTML = `
        <div class="tt-settings">
          <section class="tt-group">
            <header class="tt-group__title">插入设置</header>
            <div class="tt-group__card" data-tt-group="insert"></div>
          </section>
          <section class="tt-group">
            <header class="tt-group__title">视图外观</header>
            <div class="tt-group__card" data-tt-group="appearance"></div>
          </section>
          <section class="tt-group">
            <header class="tt-group__title">日历设置</header>
            <div class="tt-group__card" data-tt-group="calendar"></div>
          </section>
          <section class="tt-group">
            <header class="tt-group__title">任务设置</header>
            <div class="tt-group__card" data-tt-group="task"></div>
          </section>
          <section class="tt-group">
            <header class="tt-group__title">控制设置</header>
            <div class="tt-group__card" data-tt-group="control"></div>
          </section>
          <section class="tt-group">
            <header class="tt-group__title">习惯设置</header>
            <div class="tt-group__card" data-tt-group="habit"></div>
          </section>
          <section class="tt-group">
            <header class="tt-group__title">指标设置</header>
            <div class="tt-group__card" data-tt-group="metric"></div>
          </section>
          <section class="tt-group">
            <header class="tt-group__title">回顾设置</header>
            <div class="tt-group__card" data-tt-group="review"></div>
          </section>
        </div>
      `;
      const insertCard = container.querySelector('[data-tt-group="insert"]');
      const appearanceCard = container.querySelector('[data-tt-group="appearance"]');
      const calendarCard = container.querySelector('[data-tt-group="calendar"]');
      const taskCard = container.querySelector('[data-tt-group="task"]');
      const controlCard = container.querySelector('[data-tt-group="control"]');
      const habitCard = container.querySelector('[data-tt-group="habit"]');
      const metricCard = container.querySelector('[data-tt-group="metric"]');
      const reviewCard = container.querySelector('[data-tt-group="review"]');

      /* —— 插入设置：日记笔记本 —— */
      const notebookRow = this._buildRow({
        title: "日记笔记本",
        desc: "日记位置；「记录范围」选「指定笔记本」时以它为准。",
        controlType: "select",
        placeholder: "请选择笔记本",
        onChange: (v) => {
          this.data.notebook = v;
          this._persist("保存笔记本");
        },
      });
      insertCard.appendChild(notebookRow);
      /* 选项由 _refreshNotebooks 异步填充，这里只留引用 */
      this.notebookCddl = notebookRow.querySelector(".tt-cddl");

      /* —— 插入设置：记录范围 —— */
      const scopeRow = this._buildRow({
        title: "记录范围",
        desc: "哪些文档里的「时间 类型：内容」会被识别。",
        controlType: "select",
        options: RECORD_SCOPE_OPTIONS,
        value: this._recordScope(),
        onChange: (v) => {
          const scope = normRecordScope(v);
          if (this.data.recordScope === scope) return;
          this.data.recordScope = scope;
          this._persist("保存记录范围");
          /* 元信息缓存里带着 box 与日期，范围一变必须整体作废后重扫 */
          this._docMeta.clear();
          this._lifelogDockCache = null;
          this._lifelogDockCacheTime = 0;
          this._rescanOpenEditors();
          this._refreshLifeLogDockContent(true);
          const label =
            (RECORD_SCOPE_OPTIONS.find((o) => o.value === scope) || {}).label ||
            scope;
          showMessage(`${NAME}：记录范围已改为「${label}」`);
        },
      });
      insertCard.appendChild(scopeRow);

      /* —— 视图外观：紧凑模式 —— */
      appearanceCard.appendChild(
        this._buildRow({
          title: "紧凑模式",
          desc: "压缩记录间距，一屏显示更多内容。",
          controlType: "toggle",
          value: !!this.data.dockCompact,
          onChange: (v) => {
            this.data.dockCompact = v;
            this._persist("保存紧凑模式");
            this._applyDockCompact();
          },
        })
      );

      /* —— 视图外观：视图显示 ——
         日历顶栏那排段位（月 / 周 / 三 / 日 / 表格 / 习惯 / 统计 / 指标）想藏哪个点一下。
         data 里没记过的视图按显示算，所以默认就是全部显示，老用户升级零改动。 */
      appearanceCard.appendChild(
        this._buildRow({
          title: "视图显示",
          desc: "点一下隐藏 / 显示日历顶栏对应的段位，改动立刻生效；至少保留一个。默认全部显示。",
        })
      );
      const viewPick = document.createElement("div");
      viewPick.className = "tt-habitpick";
      appearanceCard.appendChild(viewPick);
      this._mountViewPicker(viewPick);

      /* —— 日历设置：数据源 —— */
      calendarCard.appendChild(
        this._buildRow({
          title: "日历数据源",
          desc: "日历标签页里展示什么：自己记的 LifeLog 记录，还是思源里创建的文档。",
          controlType: "select",
          options: CAL_SOURCE_OPTIONS,
          value: this._calSource(),
          onChange: (v) => {
            const src = normCalSource(v);
            if (this.data.calendarSource === src) return;
            this.data.calendarSource = src;
            this._persist("保存日历数据源");
            /* 换数据源等于换了一整套数据：文档那份缓存作废后重绘已打开的日历标签页 */
            this._calDocsCache = null;
            this._calDocsCacheTime = 0;
            this._refreshCalendarTabs();
            const label =
              (CAL_SOURCE_OPTIONS.find((o) => o.value === src) || {}).label || src;
            showMessage(`${NAME}：日历数据源已改为「${label}」`);
          },
        })
      );

      /* —— 任务设置：把某个类型当作任务 ——
         声明成任务的类型，其记录在日历里换成任务卡长相
         （色条 + 对勾 + 标题 + 跳转箭头），顶栏也会多出一枚「只看任务」开关。
         候选 = 数据里真实出现过的类型 + 已在任务名单里的类型
         （最近没记录也还留着，不然想取消都找不到它）。 */
      taskCard.appendChild(
        this._buildRow({
          title: "任务类型",
          desc:
            "把某个类型当作任务：这类记录在日历里显示成任务卡（带对勾与跳转箭头），顶栏还会多出一枚「只看任务」开关。点一下切换，立刻生效。",
        })
      );
      const taskPick = document.createElement("div");
      taskPick.className = "tt-habitpick";
      taskCard.appendChild(taskPick);
      this._mountTaskPicker(taskPick);

      /* —— 控制设置：类型管理 —— */
      controlCard.appendChild(
        this._buildRow({
          title: "类型管理",
          desc: "配置记录类型的显示颜色。",
          controlType: "button",
          buttonText: "管理",
          onClick: () => this._openTypesManagerModal(),
        })
      );

      /* —— 控制设置：添加记录时的类型列表 ——
         侧栏「＋」弹出的类型选择面板里显示哪些类型，按每个人的习惯三选一：
         仅用过的类型（默认，旧版行为与旧版扁平样式）/ 仅配置类型 / 全部类型（配置全量 + 记录补充）。
         改动只影响下一次打开面板（openPick 每次都现取最新设置），
         不需要重查数据库，也不用重绘已有记录。 */
      controlCard.appendChild(
        this._buildRow({
          title: "添加记录时的类型列表",
          desc:
            "点侧栏「＋」添加记录时显示哪些类型。\n" +
            "仅用过的类型（默认）：只显示记录里出现过的类型；没有记录时显示全部配置。\n" +
            "仅配置类型：只显示类型管理里配置的类型。\n" +
            "全部类型：预设与新增始终全在，并补充记录里未配置的类型。",
          controlType: "select",
          options: PICK_TYPE_MODE_OPTIONS,
          value: this._pickTypeMode(),
          onChange: (v) => {
            const mode = normPickTypeMode(v);
            if (this.data.pickTypeMode === mode) return;
            this.data.pickTypeMode = mode;
            this._persist("保存添加记录时的类型列表");
            const label =
              (PICK_TYPE_MODE_OPTIONS.find((o) => o.value === mode) || {}).label ||
              mode;
            showMessage(`${NAME}：添加记录时的类型列表已改为「${label}」`);
          },
        })
      );

      /* —— 控制设置：下划线粗细 —— */
      controlCard.appendChild(
        this._buildRow({
          title: "下划线粗细",
          desc: "记录行底部线条的宽度。",
          controlType: "select",
          options: MARK_LINE_OPTIONS,
          value: String(this._lineWidth()),
          onChange: (v) => {
            this.data.markLineWidth = normLineWidth(v);
            this._persist("保存下划线粗细");
            /* 线宽由注入的样式表控制，改完重建即可即时生效 */
            this._ensureMarkStyle();
          },
        })
      );

      /* —— 控制设置：记录底色 —— */
      controlCard.appendChild(
        this._buildRow({
          title: "记录底色",
          desc: "记录行底色的深浅，默认 3%（推荐档）。",
          controlType: "select",
          options: MARK_BG_OPTIONS,
          value: String(this._bgOpacity()),
          onChange: (v) => {
            this.data.markBgOpacity = normBgOpacity(v);
            this._persist("保存记录底色");
            /* 底色由注入的样式表控制，改完重建即可即时生效 */
            this._ensureMarkStyle();
          },
        })
      );

      /* —— 控制设置：时间计算模式 —— */
      controlCard.appendChild(
        this._buildRow({
          title: "时间计算模式",
          desc:
            "节点时间代表开始还是结束，时间轴、表格与统计都按它算。\n结束模式（默认）算上一条到当前，开始模式算当前到下一条。",
          controlType: "select",
          options: TIME_MODE_OPTIONS,
          value: this._timeCalcMode(),
          onChange: (v) => {
            const mode = normTimeMode(v);
            if (this.data.timeCalcMode === mode) return;
            this.data.timeCalcMode = mode;
            this._persist("保存时间计算模式");
            /* 区间与「持续」在渲染时现算，用缓存里的记录直接重绘即可。
               两个入口都要刷：Dock 时间轴，以及主区域的日历标签页
               （时间轴块 / 表格 / 统计 / 习惯都用同一份口径）。
               Dock 那条路里虽然也顺手刷了日历，但 Dock 没打开时它会直接返回，
               所以这里必须自己再调一次，否则改完设置当场看不到变化。 */
            this._refreshLifeLogDockContent();
            this._refreshCalendarTabs();
            /* 块上的间隔角标也是同一套口径：重算当前打开的文档即可（不写库） */
            this._backfillIntervalAttrs();
            const label =
              (TIME_MODE_OPTIONS.find((o) => o.value === mode) || {}).label || mode;
            showMessage(`${NAME}：时间计算模式已改为「${label}」`);
          },
        })
      );

      /* —— 控制设置：间隔属性（兼容旧主题，默认关） ——
         间隔是按「相邻记录」现算的派生值，不是记录自身的事实。
         写进块属性后会随 .sy 同步：两端离线期间看到的邻条不同，
         算出来就不同 → 同步判成「同一块改成不同值」→ 整篇 Conflicted。
         所以默认只做运行时显示（_syncIntervalAttrs 挂 data-tt-interval），
         不再写块属性；这里保留开关，仅供仍在读旧属性的主题 / 片段手动打开。
         打开后会恢复旧行为（写入 custom-<前缀>-interval），请自行承担多端冲突风险。 */
      controlCard.appendChild(
        this._buildRow({
          title: "间隔属性（兼容旧主题）",
          desc:
            "默认关闭。间隔已改为运行时显示，不再写入会同步的块属性（避免多端冲突）。仅当你的主题 / 代码片段必须读取旧属性时才打开 —— 打开后两端离线编辑同一篇日记仍可能生成冲突副本。",
          controlType: "toggle",
          value: !!this.data.intervalAttrs,
          onChange: (v) => {
            this.data.intervalAttrs = v;
            this._persist("保存间隔属性开关");
            /* 两种切换都要重算当前文档：
               打开 → 补写旧属性；关闭 → 把旧属性的显示压掉（空 data-tt-interval），
               否则界面会停在「显示着上一轮属性值」的状态。 */
            /* 标记样式里「没有角标就隐藏内核 ::after」的规则依赖兼容开关：
               关闭兼容后，历史 interval 属性也不该再撑出空占位。 */
            this._ensureMarkStyle();
            this._ensureIntervalStyle();
            this._backfillIntervalAttrs();
            if (v) {
              showMessage(`${NAME}：已开启旧间隔属性写入，多端同步可能产生冲突`);
            }
          },
        })
      );

      /* —— 控制设置：间隔显示 ——
         原「记录间隔显示片段 v5」那段 CSS 的功能已收进插件：开启后间隔直接贴在
         块正文右侧，不必再自己去装代码片段、也不必担心插件升级后片段失效。
         显示仍是纯 CSS（::after + attr()），浏览器只做 paint；
         区别是值来自运行时挂的 data-tt-interval，而不是会同步的块属性。
         关掉只停显示，不会影响记录本身，也不会写任何块属性。 */
      controlCard.appendChild(
        this._buildRow({
          title: "间隔显示",
          desc:
            "开启后把间隔直接贴在块正文右侧（运行时计算，不写库、不参与同步）。纯 CSS 显示，零额外开销。",
          controlType: "toggle",
          value: this._intervalBadgeOn(),
          onChange: (v) => {
            this.data.intervalBadge = v;
            this._persist("保存间隔显示开关");
            this._ensureIntervalStyle();
            if (!v) {
              /* 关掉显示时把运行时标记也撤掉：否则再次打开文档前，
                 旧标记会一直留在 DOM 上；旧属性兼容若也关着，
                 这些标记没有任何意义。 */
              document
                .querySelectorAll(
                  `[${INTERVAL_VIEW_ATTR}], [${INTERVAL_NONE_ATTR}]`
                )
                .forEach((n) => {
                  n.removeAttribute(INTERVAL_VIEW_ATTR);
                  n.removeAttribute(INTERVAL_NONE_ATTR);
                });
            }
            this._backfillIntervalAttrs();
          },
        })
      );

      /* —— 控制设置：属性名前缀 —— */
      const prefixRow = this._buildRow({
        title: "属性名前缀",
        desc: "两端固定，仅中间一段可改。",
        controlType: "input",
        value: this._attrPfx(),
      });
      controlCard.appendChild(prefixRow);
      const prefixInput = prefixRow.querySelector(".tt-attr__input");
      if (prefixInput) {
        /* 失焦或回车时规范化并落盘 */
        const commitPrefix = () => {
          const pfx = normAttrPrefix(prefixInput.value);
          prefixInput.value = pfx;
          if (this.data.attrPrefix === pfx) return;
          this.data.attrPrefix = pfx;
          this._persist("保存属性名前缀");
          showMessage(`${NAME}：属性名已改为 custom-${pfx}-*，此后新记录生效`);
          /* 前缀变了：重建标记样式，作废缓存并强制重查 */
          this._ensureMarkStyle();
          /* 间隔角标的 CSS 里写的就是属性名，前缀一变必须一起重建 */
          this._ensureIntervalStyle();
          this._lifelogDockCache = null;
          this._lifelogDockCacheTime = 0;
          this._refreshLifeLogDockContent(true);
        };
        prefixInput.addEventListener("change", commitPrefix);
        prefixInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") prefixInput.blur();
        });
      }

      /* —— 控制设置：Dock 侧边栏显示 —— */
      controlCard.appendChild(
        this._buildRow({
          title: "Dock 侧边栏显示",
          desc: "是否在思源侧栏显示 LifeLog 面板，默认开启。",
          controlType: "toggle",
          value: !!this.data.dockVisible,
          onChange: (v) => {
            this.data.dockVisible = v;
            this._persist("保存Dock显示");
            /* 即时切换侧栏 Dock 的显隐（走 DOM，不依赖 addDock 返回值） */
            this._applyDockVisibility();
          },
        })
      );

      /* —— 控制设置：时间轴视图的三个显示开关（都默认开启） ——
         只管周 / 三日 / 日这三个共用结构的视图；月视图条目与当天详情列表不动
         （那边一行里塞不下类型、也没地方放图标）。
         三个都走 _refreshCalendarTabs() 重绘：内容颜色靠容器类切换，
         另外两个直接决定标布里有没有那段 HTML，重绘一次即生效。 */
      controlCard.appendChild(
        this._buildRow({
          title: "内容颜色",
          desc: "时间轴视图里记录的文字按类型色着色；关闭时用主题的正文色与三级文字色。默认开启。",
          controlType: "toggle",
          value: !!this.data.calTextColor,
          onChange: (v) => {
            this.data.calTextColor = v;
            this._persist("保存内容颜色");
            this._refreshCalendarTabs();
          },
        })
      );

      controlCard.appendChild(
        this._buildRow({
          title: "展示类型",
          desc:
            "时间轴视图（周 / 三日 / 日）的标题写成「类型 | 内容」；关闭时只显示内容。默认开启。",
          controlType: "toggle",
          value: !!this.data.calShowType,
          onChange: (v) => {
            this.data.calShowType = v;
            this._persist("保存展示类型");
            this._refreshCalendarTabs();
          },
        })
      );

      controlCard.appendChild(
        this._buildRow({
          title: "时间图标",
          desc: "时间前面显示一枚表针图标（思源内置）。默认开启。",
          controlType: "toggle",
          value: !!this.data.calShowIcon,
          onChange: (v) => {
            this.data.calShowIcon = v;
            this._persist("保存时间图标");
            this._refreshCalendarTabs();
          },
        })
      );

      /* —— 时间轴缩放：每小时基础高度 ——
         Ctrl+滚轮 改的就是这个值（两边共用 TL_HOUR_STEPS 一份档位清单，
         所以滑轮滚过之后这里显示的一定是同一个数）。
         它同时是「弹性撑高」的基准：记录密集的小时仍会在它之上被撑高，
         而撑高的闸门（TL_HOUR_MAX_RATIO）按倍率走 —— 数据特别密时把它调大，
         记录就能压回自己所属的刻度带里。默认 40px。 */
      controlCard.appendChild(
        this._buildRow({
          title: "时间轴小时高",
          desc:
            "每小时占多少像素，决定时间轴（周 / 三日 / 日）的疏密。也可以在视图里按住 Ctrl 滚动鼠标滚轮缩放（以光标位置为中心）。",
          controlType: "select",
          options: TL_HOUR_STEPS.map((v) => ({
            value: String(v),
            label: `${v} px / 小时${v === TL_HOUR_DEFAULT ? "（默认）" : ""}`,
          })),
          value: String(this._tlBaseH()),
          onChange: (v) => {
            const want = Number(v);
            if (this._tlBaseH() === want) return;
            this._setTlBaseH(want);
            this._refreshCalendarTabs();
          },
        })
      );

      /* —— 习惯设置：挑哪些类型当习惯（「习惯」页 = 表格旁边的那个段位） ——
         不用再开一层弹窗：候选类型直接铺成芯片，点一下加 / 去，立刻落盘并重绘。
         只有挑中的类型才追踪 —— 「记录」这种量大又杂的类型不会自己挤进来。 */
      habitCard.appendChild(
        this._buildRow({
          title: "习惯类型",
          desc:
            "点一下切换。挑中的类型会在「习惯」段位里一个类型一张卡地追踪，下面还能给每个习惯单独配门槛。",
        })
      );
      /* 习惯分组：把挑中的习惯按模块归类（比如「健康习惯」装喝水、健身），
         习惯页按组分节展示。管理弹窗复用类型管理那套 .tt-modal 骨架。 */
      habitCard.appendChild(
        this._buildRow({
          title: "习惯分组",
          desc: "建几个分组，把挑中的习惯点进对应的组里；习惯页会按分组分节展示。",
          controlType: "button",
          buttonText: "管理",
          onClick: () => this._openHabitGroupModal(),
        })
      );
      const habitPick = document.createElement("div");
      habitPick.className = "tt-habitpick";
      habitCard.appendChild(habitPick);
      this._mountHabitPicker(habitPick);

      /* —— 指标设置：指标段位那份指标表（大类 + 指标）——
         指标是可选模块，默认一张空表，所以这里只给入口和一句现状说明：
         怎么建、怎么改都在「指标管理」弹窗里，不做第二套界面。 */
      if (metricCard) {
        const n = this._metrics().length;
        metricCard.appendChild(
          this._buildRow({
            title: "指标管理",
            desc: n
              ? `已定义 ${n} 个指标。指标从记录内容里抽数值（内容里写了数字，这里就有对应的走势），可按大类与日 / 周 / 月查看。`
              : "指标 = 从记录内容里抽出来的数值。还没建过：点右边的「管理」建一个。",
            controlType: "button",
            buttonText: "管理",
            onClick: () => this._openMetricManagerModal(() => this._refreshCalendarTabs()),
          })
        );
      }

      /* —— 回顾设置：工作台「回顾」分类 + 侧栏「回顾」页签，两处共用同一套规则 ——
         开关管整张卡片 / 整个页签在不在；紧跟一行管正文默认折叠还是展开；
         再下面三行各管一项挑选规则。
         每行右侧显示当前值，点它才打开**这一项**的弹窗 ——
         三项塞进同一个弹窗时，只想改条数也得先看完周期和范围，反而不清楚。
         弹窗里分「常用」（预设芯片）与「自定义」（数字步进器）两块，
         自定义区常驻，想填个 12 条不用先点开什么。
         改动只重绘已打开的日历标签页与侧栏回顾页，不重查数据库 —— 回顾读的是
         同一份缓存，池子变窄只是换个筛法。 */
      if (reviewCard) {
        reviewCard.appendChild(
          this._buildRow({
            title: "回顾",
            desc:
              "在工作台「回顾」分类和侧栏「回顾」页签里挑几条旧记录回看；同一周期内始终是同一批，点「换一批」可以再抽一次。",
            controlType: "toggle",
            value: this._reviewOn(),
            onChange: (v) => {
              this.data.reviewOn = !!v;
              this._persist("保存回顾开关");
              this._refreshCalendarTabs();
              this._refreshDockReview();
            },
          })
        );
        /* 「默认展开全文」紧跟总开关：它管的是回顾长什么样，
           属于总开关的直接延伸；条数 / 周期 / 范围是挑哪几条的规则，排在后面。 */
        const expandRow = this._buildRow({
          title: "默认展开全文",
          desc: "开启后回顾条目默认显示全文；关掉则超过三行先折叠。工作台和侧栏都生效。",
          controlType: "toggle",
          value: this._reviewExpandDefault(),
          onChange: (v) => {
            this.data.reviewExpandDefault = !!v;
            this._persist("保存回顾展开方式");
            /* 只清"默认展开"留下的例外（没人会去点「展开全文」时留下的那些），
               用户手动收起过的条目保留 —— 刚开默认展开就把自己收起的那条
               又弹开，才叫莫名其妙。 */
            if (v) this._reviewExpanded = new Set();
            else this._reviewCollapsed = new Set();
            this._refreshCalendarTabs();
            this._refreshDockReview();
          },
        });
        expandRow.dataset.reviewSettingRow = "expand";
        reviewCard.appendChild(expandRow);
        const countRow = this._buildRow({
          title: "每次条数",
          desc: "一次回顾几条记录。",
          controlType: "picker",
          buttonText: `${this._reviewCount()} 条`,
          onClick: () => this._openReviewSettingsModal("count"),
        });
        countRow.dataset.reviewSettingRow = "count";
        reviewCard.appendChild(countRow);
        const cadenceRow = this._buildRow({
          title: "回顾周期",
          desc: "多久换一批。「每周」就是这一周固定看同一批，下周自动刷新；想提前换就点「换一批」。",
          controlType: "picker",
          buttonText: this._reviewCadenceLabel(),
          onClick: () => this._openReviewSettingsModal("cadence"),
        });
        cadenceRow.dataset.reviewSettingRow = "cadence";
        reviewCard.appendChild(cadenceRow);
        const rangeRow = this._buildRow({
          title: "回顾范围",
          desc: "从多长的历史里挑。「全部」会把很久以前的记录也翻出来。",
          controlType: "picker",
          buttonText: this._reviewScopeLabel(),
          onClick: () => this._openReviewSettingsModal("scope"),
        });
        rangeRow.dataset.reviewSettingRow = "scope";
        reviewCard.appendChild(rangeRow);
      }

      /* 挂载时拉取笔记本列表（传 container 让刷新落在自己这一份上，
         设置面板在设置弹窗中复用（仅此一处）；各自刷新各自那份，不互相抢 this.notebookCddl） */
      this._refreshNotebooks(container);
    }

    /* 把三行右侧的当前值刷成最新配置。按标记批量更新，
       不依赖某一份实例（设置弹窗重开、侧栏复用都走这里）。 */
    _syncReviewSettingsRows() {
      if (typeof document === "undefined") return;
      const values = {
        count: `${this._reviewCount()} 条`,
        cadence: this._reviewCadenceLabel(),
        scope: this._reviewScopeLabel(),
      };
      document.querySelectorAll("[data-review-setting-row]").forEach((row) => {
        const key = row.dataset.reviewSettingRow;
        const valueEl = row.querySelector(".tt-row__picker-value");
        if (valueEl && values[key]) valueEl.textContent = values[key];
      });
    }

    /* 任务设置的芯片区：候选 = 数据里出现过的类型 + 已在任务名单里的类型，
       点一下切换「算不算任务」。芯片上带一个小对勾，一眼看出哪些已经是任务。
       与习惯选择器同一套 .tt-habitpick 芯片样式，设置面板里观感统一。
       用 onclick 而不是 addEventListener —— 每次点击都会重排这段 HTML。 */
    _mountTaskPicker(host) {
      if (!host) return;
      const picked = new Set(this._taskTypes());
      /* 候选固定取**记录**那份数据（任务只对记录成立）：
         即使当前数据源切成了「创建的文档」，这里也得列记录里的类型，
         否则一换数据源任务设置就空了、连已选的任务都看不见。 */
      const src = Array.isArray(this._lifelogDockCache)
        ? this._lifelogDockCache
        : this._calSource() === "docs"
          ? []
          : this._calSourceRecords() || [];
      const count = new Map();
      src.forEach((r) => {
        const t = ((r && r.type) || "").trim();
        if (t) count.set(t, (count.get(t) || 0) + 1);
      });
      const cands = Array.from(count.entries()).map(([name, cnt]) => ({
        name,
        cnt,
        color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
      }));
      /* 已在任务名单里、但最近一条记录都没有的类型**必须**列出来：
         否则用户想取消它都找不到入口。这条不受下面「零计数不显示」的影响。 */
      picked.forEach((name) => {
        if (!cands.some((c) => c.name === name)) {
          cands.push({
            name,
            cnt: 0,
            color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
          });
        }
      });
      /* 兜底：一条记录都没有时（首次使用），把类型管理里配好的类型铺出来 ——
         否则这一屏要么是空的、要么只剩已选那几个，都没法新增。
         有数据时不走这条：那时"只留有数据的"才是对的规则。 */
      const hasData = cands.some((c) => c.cnt > 0);
      if (!hasData) {
        const known = new Set();
        (this.data.typeGroups || []).forEach((g) => {
          (g.items || []).forEach((i) => {
            const name = ((i && i.name) || "").trim();
            if (!name || known.has(name)) return;
            if (cands.some((c) => c.name === name)) return;
            known.add(name);
            cands.push({
              name,
              cnt: 0,
              color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
            });
          });
        });
      }
      /* 零计数的类型不铺出来：类型管理里通常囤了一大堆从没记过的类型，
         全列出来会把这一屏塞成两三行灰芯片，真正有数据的反而被淹掉。
         唯一的例外是**已选中的** —— 没记录也得留个能取消的入口。
         （上面那次兜底只在"完全没数据"时跑，那时 hasData 为假，
         这道过滤整段跳过 —— 补进来的芯片正好都留着当入口。） */
      if (hasData) {
        for (let i = cands.length - 1; i >= 0; i--) {
          if (cands[i].cnt === 0 && !picked.has(cands[i].name)) cands.splice(i, 1);
        }
      }
      cands.sort((a, b) => b.cnt - a.cnt || a.name.localeCompare(b.name, "zh"));
      if (!cands.length) {
        host.innerHTML =
          '<div class="tt-habitpick__empty">日历数据里还没出现过类型 —— 先记几条再看。</div>';
        return;
      }
      host.innerHTML = `<div class="tt-habitpick__chips">${cands
        .map(
          (c) =>
            `<button class="tt-habitpick__chip${
              picked.has(c.name) ? " on" : ""
            }" type="button" data-task-type="${escapeHtml(c.name)}">
                <span class="tt-habitpick__dot" style="background:${escapeHtml(
                  c.color
                )}"></span>
                <span class="tt-habitpick__name">${escapeHtml(c.name)}</span>
                ${
                  picked.has(c.name)
                    ? this._taskCheckSvg("tt-taskpick__tick", 11)
                    : `<span class="tt-habitpick__count">${c.cnt}</span>`
                }
            </button>`
        )
        .join("")}</div>`;
      host.onclick = (e) => {
        const chip = e.target.closest && e.target.closest("[data-task-type]");
        if (!chip) return;
        const name = chip.dataset.taskType || "";
        if (!name) return;
        const next = new Set(this._taskTypes());
        if (next.has(name)) next.delete(name);
        else next.add(name);
        this.data.taskTypes = Array.from(next);
        /* 一个任务类型都不剩了：把「只看任务」一起关掉，
           否则下次再加类型时日历会莫名其妙只剩任务（开关还亮着）。 */
        if (!this.data.taskTypes.length) this._calTabTaskOnly = false;
        this._persist("保存任务类型");
        this._mountTaskPicker(host);
        /* 「已完成」胶囊的样式规则是按任务类型生成的（见 _ensureMarkStyle），
           类型名单一变就得重建，否则刚取消的类型在正文里仍挂着胶囊。 */
        this._ensureMarkStyle();
        /* 任务卡 / 「只看任务」开关都长在日历上，改完立刻重绘一次 */
        this._refreshCalendarTabs();
      };
    }

    /* 习惯设置的芯片区：把「日历数据里出现过的类型」铺成一行行小芯片，
       点一下加 / 去。改完立刻落盘 + 重绘日历标签页（开着习惯页时不用手动刷新）。
       用 onclick（不是 addEventListener）—— 每点一次都会重排这段 HTML，
       重新赋值监听不会越挂越多。 */
    _mountHabitPicker(host) {
      if (!host) return;
      /* 记下宿主：习惯分组弹窗关掉时要刷新这一份（门槛卡头部的分组小标） */
      this._habitPickHost = host;
      const picked = new Set(this._habitTypes());
      const cands = this._habitCandidates();
      if (!cands.length) {
        host.innerHTML =
          '<div class="tt-habitpick__empty">日历数据里还没出现过类型 —— 先记几条再看。</div>';
        return;
      }
      const chips = cands
        .map(
          (c) =>
            `<button class="tt-habitpick__chip${
              picked.has(c.name) ? " on" : ""
            }" type="button" data-habit-type="${escapeHtml(c.name)}">
                <span class="tt-habitpick__dot" style="background:${escapeHtml(c.color)}"></span>
                <span class="tt-habitpick__name">${escapeHtml(c.name)}</span>
                <span class="tt-habitpick__count">${c.cnt}</span>
            </button>`
        )
        .join("");
      /* 挑中的习惯各配一套目标模型：单位（次数 / 分钟）× 方向（好 / 坏习惯）×
         周期（日 / 周 / 月）× 目标值。等级色由目标值自动推导，不再手填 5 档。 */
      const segHtml = (options, cur, attr) =>
        `<span class="tt-habitpick__units">${options
          .map(
            (o) =>
              `<button class="tt-habitpick__unit${
                cur === o.value ? " on" : ""
              }" type="button" data-habit-${attr}="${o.value}">${o.label}</button>`
          )
          .join("")}</span>`;
      /* YYYY-MM-DD → 「9月1日 周二」：时间范围胶囊上的短标（与习惯页「范围」同款） */
      const dayLabel = (s) => {
        const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return "";
        const d = new Date(+m[1], +m[2] - 1, +m[3]);
        const wd = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
        return `${d.getMonth() + 1}月${d.getDate()}日 周${wd}`;
      };
      const cfgs = this._habitTypes()
        .map((type) => {
          const cfg = this._habitConfig(type);
          const color = this._colorOf(type) || DEFAULT_TYPE_COLOR;
          const periodWord = HABIT_PERIOD_LABEL[cfg.period];
          /* 目标行前缀：坏习惯用「<」，天数计法固定「≥」 */
          const cmp = cfg.dir === "bad" ? "<" : "≥";
          const goalLabel =
            cfg.period !== "day" && cfg.goalUnit === "days"
              ? `${periodWord} ≥`
              : `${periodWord} ${cmp}`;
          const goalSuffix =
            cfg.period !== "day" && cfg.goalUnit === "days"
              ? "天"
              : cfg.unit === "min"
                ? "分钟"
                : "次";
          /* 时间范围行：胶囊按钮 + 自绘日历弹层 —— 直接复用习惯页「范围」那套
             组件与样式（.north-caltab-habit-range / -rfield / -rcal 是全局类），
             不用原生 date 输入。开合状态存 this._habitDateEdit（{type, which}），
             弹层浏览的月份存 this._habitDateView，重排后不丢。 */
          const dateField = (which, val) => {
            const open =
              this._habitDateEdit &&
              this._habitDateEdit.type === type &&
              this._habitDateEdit.which === which;
            const label = val
              ? dayLabel(val)
              : which === "start"
                ? "开始日期"
                : "结束日期";
            return `<button type="button" class="north-caltab-habit-rfield${
              open ? " open" : ""
            }${val ? "" : " is-empty"}" data-habit-datebtn="${which}">${escapeHtml(
              label
            )}</button>`;
          };
          const dateCal = (which, val) => {
            const open =
              this._habitDateEdit &&
              this._habitDateEdit.type === type &&
              this._habitDateEdit.which === which;
            if (!open) return "";
            const view =
              this._habitDateView instanceof Date
                ? this._habitDateView
                : new Date();
            const y = view.getFullYear();
            const m = view.getMonth();
            const selKey = String(val || "");
            const todayKey = this._calKey(new Date());
            const ws = this._calWeekStart();
            const first = new Date(y, m, 1);
            const lead =
              ws === 1
                ? first.getDay() === 0
                  ? 6
                  : first.getDay() - 1
                : first.getDay();
            const dim = new Date(y, m + 1, 0).getDate();
            const WD = ["日", "一", "二", "三", "四", "五", "六"];
            const weekHead = Array.from(
              { length: 7 },
              (_, i) => `<span>${WD[(ws + i) % 7]}</span>`
            ).join("");
            /* 网格：首行按每周起始日留出上月尾巴，末尾补下月开头 —— 与习惯页同款 */
            const total = Math.ceil((lead + dim) / 7) * 7;
            const start = new Date(y, m, 1 - lead);
            let cells = "";
            for (let i = 0; i < total; i++) {
              const dt = new Date(start);
              dt.setDate(start.getDate() + i);
              const key = this._calKey(dt);
              const cls = [];
              if (dt.getMonth() !== m) cls.push("is-out");
              if (key === todayKey) cls.push("is-today");
              if (key === selKey) cls.push("is-sel");
              cells += `<button type="button" class="${cls.join(
                " "
              )}" data-habit-datepick="${key}">${dt.getDate()}</button>`;
            }
            return `<div class="north-caltab-habit-rcal open">
                    <div class="north-caltab-habit-rcal-head">
                        <button type="button" class="north-caltab-habit-rcal-arrow" data-habit-datenav="prev" data-tip="上个月"><svg viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><use xlink:href="#iconLeft"></use></svg></button>
                        <span class="north-caltab-habit-rcal-title">${y}年${m + 1}月</span>
                        <button type="button" class="north-caltab-habit-rcal-arrow" data-habit-datenav="next" data-tip="下个月"><svg viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><use xlink:href="#iconRight"></use></svg></button>
                    </div>
                    <div class="north-caltab-habit-rcal-week">${weekHead}</div>
                    <div class="north-caltab-habit-rcal-grid">${cells}</div>
                </div>`;
          };
          const dateRow = `<div class="tt-habitpick__daterow">
                    <span class="tt-habitpick__dlabel">时间范围</span>
                    <span class="north-caltab-habit-range">${dateField(
                      "start",
                      cfg.start
                    )}<span class="north-caltab-habit-range-sep">至</span>${dateField(
            "end",
            cfg.end
          )}${dateCal("start", cfg.start)}${dateCal("end", cfg.end)}</span>${
            cfg.start || cfg.end
              ? `<button type="button" class="tt-habitpick__dclear" data-habit-dclear>不限</button>`
              : `<span class="tt-habitpick__dnote">留空 = 一直都在</span>`
          }
                </div>`;
          /* 内容口径三件套：命中词 / 排除词 / 数字次数。
             命中词与排除词留空 = 不按内容筛（老习惯的默认行为，零迁移）；
             「数字次数」打开后，一条记录记几次不再固定为 1，而是看它内容里的数字
             —— 右边那排选「一条内容里出现多个数字时怎么并」。 */
          const numRow = `<div class="tt-habitpick__kwrow">
                    <label class="tt-habitpick__kw"><span>命中词</span><input type="text" maxlength="60" value="${escapeHtml(
                      cfg.match || ""
                    )}" placeholder="内容含这个词才算（留空 = 全都要）" data-habit-match autocomplete="off"></label>
                    <label class="tt-habitpick__kw"><span>排除词</span><input type="text" maxlength="60" value="${escapeHtml(
                      cfg.exclude || ""
                    )}" placeholder="出现就跳过" data-habit-exclude autocomplete="off"></label>
                </div>
                <div class="tt-habitpick__numrow">
                    <button type="button" class="tt-habitpick__numon${
                      cfg.num ? " on" : ""
                    }" data-habit-num>数字次数</button>
                    ${cfg.num ? segHtml(HABIT_NUM_PICKS, cfg.pick, "pick") : ""}
                    <span class="tt-habitpick__numhint">${
                      cfg.num
                        ? "一条记录记几次 = 它内容里的数字（多个按左边那档并，抽不到数字记 0 次）"
                        : "打开后：一条记录记几次按它内容里的数字算，而不是固定 1 次"
                    }</span>
                </div>`;
          return `<div class="tt-habitpick__cfg" data-habit-cfg="${escapeHtml(
            type
          )}" style="--tt-c:${escapeHtml(color)}">
                <div class="tt-habitpick__cfghead">
                    <span class="tt-habitpick__dot" style="background:${escapeHtml(color)}"></span>
                    <span class="tt-habitpick__name">${escapeHtml(type)}</span>${
                      this._habitGroupOf(type)
                        ? `<span class="tt-habitpick__gtag">${escapeHtml(
                            this._habitGroupOf(type)
                          )}</span>`
                        : ""
                    }
                    <span class="tt-habitpick__cfgright">
                        <label class="tt-habitpick__alias"><span>别名</span><input type="text" maxlength="16" value="${escapeHtml(
                          cfg.alias
                        )}" placeholder="${escapeHtml(type)}" data-habit-alias autocomplete="off"></label>
                    </span>
                </div>
                <div class="tt-habitpick__model">
                    ${segHtml(HABIT_UNITS, cfg.unit, "unit")}
                    ${segHtml(HABIT_DIRS, cfg.dir, "dir")}
                    ${segHtml(HABIT_PERIODS, cfg.period, "period")}
                    ${
                      cfg.period === "day"
                        ? ""
                        : segHtml(HABIT_GUNITS, cfg.goalUnit, "gunit")
                    }
                    <label class="tt-habitpick__goalrow">
                        <span>${goalLabel}</span>
                        <input type="number" min="1" max="9999" step="1" value="${cfg.goal}" data-habit-goal autocomplete="off">
                        <span>${goalSuffix}</span>
                    </label>
                    <span class="tt-habitpick__goalrow" data-habit-lv1row>
                        <span>浅档</span>
                        ${segHtml(
                          [
                            { value: "", label: "标准" },
                            { value: "mid", label: "适中" },
                            { value: "deep", label: "较深" },
                          ],
                          cfg.lv1 || "",
                          "lv1"
                        )}
                    </span>
                    <span class="tt-habitpick__goalrow" data-habit-costrow data-tip="${escapeHtml(
                      HABIT_COST_TIP
                    )}">
                        <span>维持成本</span>
                        ${segHtml(HABIT_COSTS, cfg.cost || "", "cost")}
                    </span>
                </div>
                ${dateRow}
                ${numRow}
            </div>`;
        })
        .join("");
      host.innerHTML =
        `<div class="tt-habitpick__chips">${chips}</div>` +
        (cfgs
          ? `<div class="tt-habitpick__hint">下面给每个习惯配目标模型：好习惯达到目标算达标，坏习惯低于目标算达标（比如「玩手机每天 &lt; 2 小时」）。日目标按天结算；周 / 月目标可选「合计」（整段周期累计达到目标值）或「天数」（周期内达标 N 天）。热力图的 5 级色由目标值自动推导 —— 日目标按目标的倍数，周 / 月目标按周期内累计进度，不用手填档位。「浅档」= 等级 1（打卡量最少那种）的深浅，只影响这个习惯：一天就记一次的习惯选「适中 / 较深」后，年视图里的格子更容易看见。另外，每个习惯想看的时段本来就不一样（打卡看「近 100 天」，另一个只看「本月」）—— 习惯卡名字旁边那枚日期胶囊可以给单个习惯单独设「查看窗口」，互不干扰；没设过的习惯继续跟习惯页顶部那排段位走。最后两行是「内容口径」：一个习惯原先只认「类型」（同类型记录统统算数），填了<b>命中词</b>之后就只认内容里出现了这些词的记录，<b>排除词</b>再把其中不想算的挑出去（比如「运动」类型里只想数「跑步」、把「拉伸」排除），留空则完全不筛；<b>数字次数</b>打开后，一条记录记几次不再固定为 1，而是读它内容里的数字（「做了 20 个俯卧撑」→ 20 次），一条内容里有多个数字时按旁边那档合并，抽不到数字的记录记 0 次。这三样只影响「哪些记录算数、一条算几次」，时长（分钟口径）照旧按记录本身累加。</div><div class="tt-habitpick__cfgs">${cfgs}</div>`
          : "");
      /* 用 onclick / onchange 覆盖式绑定：每次重排都重新赋值，监听不会越挂越多 */
      host.onclick = (e) => {
        /* 时间范围：胶囊开合（再点同一个收起）—— 与习惯页「范围」同一套交互。
           打开时让弹层先停在该字段当前日期的那个月（没设就看今天这月）。 */
        const dateBtn = e.target.closest && e.target.closest("[data-habit-datebtn]");
        if (dateBtn) {
          const box = dateBtn.closest("[data-habit-cfg]");
          if (!box) return;
          const type = box.dataset.habitCfg;
          const which = dateBtn.dataset.habitDatebtn === "end" ? "end" : "start";
          const same =
            this._habitDateEdit &&
            this._habitDateEdit.type === type &&
            this._habitDateEdit.which === which;
          if (same) {
            this._habitDateEdit = null;
          } else {
            const cfg = this._habitConfig(type);
            const cur = which === "start" ? cfg.start : cfg.end;
            const m = String(cur || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
            const base = m ? new Date(+m[1], +m[2] - 1, 1) : new Date();
            this._habitDateEdit = { type, which };
            this._habitDateView = new Date(base.getFullYear(), base.getMonth(), 1);
          }
          this._mountHabitPicker(host);
          return;
        }
        /* 日历弹层翻月：只动浏览月份，不改值 */
        const dateNav = e.target.closest && e.target.closest("[data-habit-datenav]");
        if (dateNav) {
          const dir = dateNav.dataset.habitDatenav === "next" ? 1 : -1;
          const view =
            this._habitDateView instanceof Date ? this._habitDateView : new Date();
          this._habitDateView = new Date(
            view.getFullYear(),
            view.getMonth() + dir,
            1
          );
          this._mountHabitPicker(host);
          return;
        }
        /* 选日子：写进对应那一头，弹层收起（与习惯页「选完即收」一致）。
           另一头保持原样，所以先设开始还是先设结束都行；写反了
           _habitSetConfig 会自动对调。 */
        const datePick = e.target.closest && e.target.closest("[data-habit-datepick]");
        if (datePick) {
          const box = datePick.closest("[data-habit-cfg]");
          const edit = this._habitDateEdit;
          if (!box || !edit) return;
          const key = datePick.dataset.habitDatepick || "";
          if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
            const type = box.dataset.habitCfg;
            const cfg = this._habitConfig(type);
            if (edit.which === "end") cfg.end = key;
            else cfg.start = key;
            this._habitSetConfig(type, cfg);
            this._refreshCalendarTabs();
          }
          this._habitDateEdit = null;
          this._mountHabitPicker(host);
          return;
        }
        /* 「不限」：清掉时间范围，回到一直都在 */
        const dclear = e.target.closest && e.target.closest("[data-habit-dclear]");
        if (dclear) {
          const box = dclear.closest("[data-habit-cfg]");
          if (!box) return;
          const type = box.dataset.habitCfg;
          const cfg = this._habitConfig(type);
          cfg.start = "";
          cfg.end = "";
          this._habitSetConfig(type, cfg);
          this._mountHabitPicker(host);
          this._refreshCalendarTabs();
          return;
        }
        /* 「数字次数」开关：只翻一个布尔再重排 —— 打开后右边才长出「取值」那排，
           所以要 _mountHabitPicker 而不是只切个 class。 */
        const numBtn = e.target.closest && e.target.closest("[data-habit-num]");
        if (numBtn) {
          const box = numBtn.closest("[data-habit-cfg]");
          if (!box) return;
          const type = box.dataset.habitCfg;
          const cfg = this._habitConfig(type);
          cfg.num = !cfg.num;
          this._habitSetConfig(type, cfg);
          this._mountHabitPicker(host);
          this._refreshCalendarTabs();
          return;
        }
        /* 维持成本档（国策框架）：四档，和上面那排通用分段不共用逻辑 ——
           它多一条「再点一次同一档 = 取消标注」：这块是**可选的告示牌**，
           得能摘下来，摘了就不参与任何判断、图上也不画。
           所以这一段写在通用循环之前，自己处理。 */
        const costBtn =
          e.target.closest && e.target.closest("[data-habit-cost]");
        if (costBtn) {
          const box = costBtn.closest("[data-habit-cfg]");
          if (!box) return;
          const type = box.dataset.habitCfg;
          const cfg = this._habitConfig(type);
          const v = costBtn.dataset.habitCost || "";
          cfg.cost = cfg.cost === v ? "" : v;
          this._habitSetConfig(type, cfg);
          this._mountHabitPicker(host);
          this._refreshCalendarTabs();
          return;
        }
        /* 六段切换（单位 / 方向 / 周期 / 计法 / 浅档 / 数字次数的取值）共用一套逻辑 */
        const ATTRS = ["unit", "dir", "period", "gunit", "lv1", "pick"];
        for (const attr of ATTRS) {
          const btn = e.target.closest && e.target.closest(`[data-habit-${attr}]`);
          if (!btn) continue;
          const box = btn.closest("[data-habit-cfg]");
          if (!box) return;
          const type = box.dataset.habitCfg;
          const cfg = this._habitConfig(type);
          const v = btn.dataset[`habit${attr[0].toUpperCase()}${attr.slice(1)}`];
          const key = attr === "gunit" ? "goalUnit" : attr;
          if (cfg[key] === v) return;
          cfg[key] = v;
          if (key === "unit") {
            /* 换了量纲，目标值换成该单位的默认（次数 1 次 ↔ 分钟 30 分） */
            cfg.goal = HABIT_GOAL_DEFAULT[cfg.unit];
          }
          if (key === "period") {
            /* 日目标没有「合计 / 天数」之分，切回日目标时计法归位 */
            if (v === "day") cfg.goalUnit = "value";
          }
          this._habitSetConfig(type, cfg);
          this._mountHabitPicker(host);
          this._refreshCalendarTabs();
          return;
        }
        const chip = e.target.closest && e.target.closest("[data-habit-type]");
        if (!chip) {
          /* 点在空白处：收起可能还开着的日历弹层（别让浮层一直挂着） */
          if (this._habitDateEdit) {
            this._habitDateEdit = null;
            this._mountHabitPicker(host);
          }
          return;
        }
        const name = chip.dataset.habitType;
        /* 以当前设置为基础改，不依赖 DOM 顺序；Set 保序 → 习惯卡的先后＝点选先后 */
        const next = new Set(this._habitTypes());
        if (next.has(name)) next.delete(name);
        else next.add(name);
        this.data.habitTypes = Array.from(next);
        this._persist("保存习惯类型");
        this._mountHabitPicker(host);
        this._refreshCalendarTabs();
      };
      /* 文本类输入用 change（失焦 / 回车）触发：免得每敲一个字就重绘一次日历。
         别名与门槛输入都走这里。 */
      host.onchange = (e) => {
        const aliasInput =
          e.target.closest && e.target.closest("[data-habit-alias]");
        if (aliasInput) {
          const box = aliasInput.closest("[data-habit-cfg]");
          if (!box) return;
          const type = box.dataset.habitCfg;
          const cfg = this._habitConfig(type);
          cfg.alias = String(aliasInput.value == null ? "" : aliasInput.value).trim();
          this._habitSetConfig(type, cfg);
          aliasInput.value = cfg.alias;
          this._refreshCalendarTabs();
          return;
        }
        /* 内容口径：命中词 / 排除词。两个都是「空格 / 逗号分隔的多个词」
           （拆词交给 metricKw，与指标共用同一套分隔符），失焦或回车才落盘。 */
        const kwInput = e.target.closest && e.target.closest("[data-habit-match]");
        const exInput = kwInput
          ? null
          : e.target.closest && e.target.closest("[data-habit-exclude]");
        if (kwInput || exInput) {
          const box = (kwInput || exInput).closest("[data-habit-cfg]");
          if (!box) return;
          const type = box.dataset.habitCfg;
          const cfg = this._habitConfig(type);
          if (kwInput) cfg.match = String(kwInput.value == null ? "" : kwInput.value).trim();
          else cfg.exclude = String(exInput.value == null ? "" : exInput.value).trim();
          this._habitSetConfig(type, cfg);
          if (kwInput) kwInput.value = cfg.match;
          else exInput.value = cfg.exclude;
          this._refreshCalendarTabs();
          return;
        }
        const input = e.target.closest && e.target.closest("[data-habit-goal]");
        if (!input) return;
        const box = input.closest("[data-habit-cfg]");
        if (!box) return;
        const type = box.dataset.habitCfg;
        const cfg = this._habitConfig(type);
        const raw = String(input.value == null ? "" : input.value).trim();
        const v = Math.max(1, Math.min(99999, parseFloat(raw) || 1));
        cfg.goal = v;
        this._habitSetConfig(type, cfg);
        input.value = v;
        this._refreshCalendarTabs();
      };
    }

    /* 视图显示的芯片区：顶栏八个段位铺成一行小芯片，亮着 = 显示。
       点一下切换显隐，改完立刻落盘 + 重绘已打开的日历标签页。
       复用习惯选择器那套 .tt-habitpick 芯片样式，视觉与设置面板其它区块一致。 */
    _mountViewPicker(host) {
      if (!host) return;
      const on = (k) => this._calViewOn(k);
      host.innerHTML = `<div class="tt-habitpick__chips">${CAL_TAB_VIEWS.map(
        (k) =>
          `<button class="tt-habitpick__chip${
            on(k) ? " on" : ""
          }" type="button" data-caltab-viewtoggle="${k}">${escapeHtml(
            CAL_TAB_VIEW_LABELS[k] || k
          )}</button>`
      ).join("")}</div>`;
      host.onclick = (e) => {
        const chip = e.target.closest && e.target.closest("[data-caltab-viewtoggle]");
        if (!chip) return;
        const key = chip.dataset.caltabViewtoggle || "";
        if (CAL_TAB_VIEWS.indexOf(key) < 0) return;
        if (on(key)) {
          /* 最后一枚不能关：顶栏一个段位都不剩就没人能切回去了 */
          if (CAL_TAB_VIEWS.filter(on).length <= 1) {
            showMessage(`${NAME}：至少保留一个视图`);
            return;
          }
          if (!this.data.calTabViews || typeof this.data.calTabViews !== "object") {
            this.data.calTabViews = {};
          }
          this.data.calTabViews[key] = false;
        } else {
          if (!this.data.calTabViews || typeof this.data.calTabViews !== "object") {
            this.data.calTabViews = {};
          }
          this.data.calTabViews[key] = true;
        }
        this._persist("保存视图显示");
        chip.classList.toggle("on", on(key));
        /* 正看着的视图被藏掉时，重绘会把画面退回第一个开着的段位 */
        this._refreshCalendarTabs();
      };
    }

    /* ===================== 设置面板通用组件 ===================== */

    /* 构造一行：左列（标题 + 描述） + 右列（控件：select / toggle / button / input）
       select 需传 options（[{ value, label }]），可再传 placeholder 与 onChange。 */
    _buildRow({
      title,
      desc,
      controlType,
      value,
      onChange,
      onClick,
      buttonText,
      options,
      placeholder,
    }) {
      const row = document.createElement("div");
      row.className = "tt-row";

      const left = document.createElement("div");
      left.className = "tt-row__left";
      const titleEl = document.createElement("div");
      titleEl.className = "tt-row__title";
      titleEl.textContent = title;
      const descEl = document.createElement("div");
      descEl.className = "tt-row__desc";
      descEl.textContent = desc;
      left.appendChild(titleEl);
      left.appendChild(descEl);
      row.appendChild(left);

      const right = document.createElement("div");
      right.className = "tt-row__right";

      if (controlType === "select") {
        /* 轻语同款自定义下拉（cddl）：触发按钮 + 弹出层，避免原生 select 的浏览器外观 */
        right.appendChild(
          this._buildCddl({ options, value, placeholder, onChange })
        );
      } else if (controlType === "toggle") {
        right.appendChild(this._buildToggle(!!value, onChange));
      } else if (controlType === "button") {
        const btn = document.createElement("button");
        btn.className = "tt-row__button";
        btn.type = "button";
        btn.textContent = buttonText || "管理";
        if (typeof onClick === "function") {
          btn.addEventListener("click", onClick);
        }
        right.appendChild(btn);
      } else if (controlType === "picker") {
        /* 设置行的「当前值 + 下拉箭头」：长得像下拉，点开却是这一项自己的弹窗。
           选项多、还要带自定义输入时，原生下拉装不下，弹窗才有地方讲清楚。 */
        const btn = document.createElement("button");
        btn.className = "tt-row__picker";
        btn.type = "button";
        btn.innerHTML = `<span class="tt-row__picker-value">${escapeHtml(
          buttonText || ""
        )}</span><svg class="tt-row__picker-arrow" width="10" height="10" viewBox="0 0 10 10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        if (typeof onClick === "function") {
          btn.addEventListener("click", onClick);
        }
        right.appendChild(btn);
      } else if (controlType === "input") {
        /* 前后固定文字夹一个输入框，直观表达「只有中段可以改」 */
        const attr = document.createElement("div");
        attr.className = "tt-attr";
        const pre = document.createElement("span");
        pre.className = "tt-attr__fix";
        pre.textContent = "custom-";
        const input = document.createElement("input");
        input.className = "tt-attr__input";
        input.type = "text";
        input.spellcheck = false;
        input.setAttribute("autocomplete", "off");
        input.maxLength = 24;
        input.placeholder = DEFAULT_ATTR_PREFIX;
        input.value = value == null ? "" : String(value);
        const post = document.createElement("span");
        post.className = "tt-attr__fix";
        post.textContent = "-content";
        attr.appendChild(pre);
        attr.appendChild(input);
        attr.appendChild(post);
        right.appendChild(attr);
      }

      row.appendChild(right);
      return row;
    }

    /* 构造一个自定义下拉（cddl）并绑定交互：开合、选中、外部点击收起。
       options 为 [{ value, label }]；列表为空时弹出层留给调用方异步填充（如笔记本列表）。
       选中后调用 onChange(值)，同时把显示文案与选中态就地更新。 */
    _buildCddl({ options, value, placeholder, onChange }) {
      const list = Array.isArray(options) ? options : [];
      const cddl = document.createElement("div");
      cddl.className = "tt-cddl";
      cddl.innerHTML = `
        <button type="button" class="tt-cddl__trigger">
          <span class="tt-cddl__value"></span>
          <svg class="tt-cddl__arrow" width="10" height="10" viewBox="0 0 10 10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <div class="tt-cddl__popup"></div>
      `;
      const trigger = cddl.querySelector(".tt-cddl__trigger");
      const popup = cddl.querySelector(".tt-cddl__popup");
      const valueEl = cddl.querySelector(".tt-cddl__value");
      const fallback = placeholder || "请选择";

      cddl.dataset.value = value == null ? "" : String(value);
      const current = cddl.dataset.value;
      const hit = list.find((o) => String(o.value) === current);
      valueEl.textContent = hit ? hit.label : fallback;
      if (list.length) {
        popup.innerHTML = list
          .map(
            (o) =>
              `<div class="tt-cddl__item${
                String(o.value) === current ? " active" : ""
              }" data-value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</div>`
          )
          .join("");
      }

      /* 触发：开/关弹出层；向下空间不足时改为向上展开（与轻语一致） */
      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const willOpen = !cddl.classList.contains("open");
        cddl.classList.toggle("open", willOpen);
        if (willOpen) {
          const r = trigger.getBoundingClientRect();
          const ph = popup.scrollHeight || 220;
          cddl.classList.toggle(
            "drop-up",
            r.bottom + ph > window.innerHeight - 8
          );
        }
      });

      /* 选择某一项：更新值、文案与选中态，然后收起 */
      popup.addEventListener("click", (e) => {
        const item = e.target.closest(".tt-cddl__item");
        if (!item) return;
        cddl.dataset.value = item.dataset.value || "";
        valueEl.textContent = item.textContent || fallback;
        popup
          .querySelectorAll(".tt-cddl__item")
          .forEach((i) => i.classList.toggle("active", i === item));
        cddl.classList.remove("open");
        if (typeof onChange === "function") onChange(cddl.dataset.value);
      });

      this._bindCddlDocClick();
      return cddl;
    }

    /* 全局共用一份外部点击监听：收起页面上所有打开的下拉 */
    _bindCddlDocClick() {
      if (this._cddlDocClick) return;
      this._cddlDocClick = (e) => {
        document.querySelectorAll(".tt-cddl.open").forEach((el) => {
          if (!el.contains(e.target)) el.classList.remove("open");
        });
      };
      document.addEventListener("click", this._cddlDocClick);
    }

    /* ===================== 取色面板 =====================
       给一个色块按钮装上取色面板：HSV 面板 + 色相条 + 透明度条，
       输入区支持 Hex / RGB / HSL 三种模式（默认 Hex），下方是「最近使用颜色」
       与「系统预设颜色」。

       面板不是就地插进文档，而是挂到 document.body 上 fixed 定位 ——
       设置弹窗与类型管理弹窗都带 overflow:hidden，留在原地会被裁掉。

       改色回抛策略：拖动过程中约 90ms 节流一次（onChange），松手立刻补一次并
       记入「最近使用」——拖动时每帧都回抛的话，外部要重建标记样式与 Dock，
       60fps 下会明显掉帧。 */
    _initColorPicker(trigger, opts) {
      const options = opts || {};
      const initial = parseColor(options.color) || parseColor(DEFAULT_TYPE_COLOR);

      trigger.classList.add("tt-cpicker-trigger");
      trigger.type = "button";
      trigger.innerHTML = '<span class="tt-cpicker-swatch"><i></i></span>';
      const triggerFill = trigger.querySelector(".tt-cpicker-swatch > i");

      /* 面板打开期间改的是 work（副本），没提交就关掉不留痕 */
      let work = Object.assign({}, rgbToHsv(initial), { a: initial.a });
      let mode = "hex";
      let panel = null;
      let emitTimer = 0;
      let lastEmit = 0;
      /* 面板打开期间挂在全局的三个监听，close 时按引用摘掉 */
      let hDocDown = null;
      let hKeyDown = null;
      let hViewport = null;

      const rgbaOf = (d) => {
        const c = hsvToRgb(d.h, d.s, d.v);
        return { r: c.r, g: c.g, b: c.b, a: d.a };
      };
      const cssOf = (d) => rgbaToCss(rgbaOf(d));

      /* 没开面板时也要把当前颜色画在触发按钮上 */
      const paintTrigger = () => {
        triggerFill.style.background = cssOf(work);
        trigger.dataset.color = cssOf(work);
      };
      paintTrigger();

      const setColor = (value) => {
        const rgba = parseColor(value);
        if (!rgba) return;
        const hsv = rgbToHsv(rgba);
        work = { h: hsv.h, s: hsv.s, v: hsv.v, a: rgba.a };
        paintTrigger();
      };

      const open = () => {
        if (panel) return;
        /* 每次打开都从触发按钮上的当前色重建编辑态 */
        setColor(trigger.dataset.color || options.color);

        const el = document.createElement("div");
        el.className = "tt-cpicker";
        el.style.zIndex = String(CPICKER_Z);
        el.innerHTML = `
          <div class="tt-cpicker__sv"><span class="tt-cpicker__sv-dot"></span></div>
          <div class="tt-cpicker__colors">
            <div class="tt-cpicker__bars">
              <div class="tt-cpicker__bar tt-cpicker__hue"><span class="tt-cpicker__dot"></span></div>
              <div class="tt-cpicker__bar tt-cpicker__alpha"><span class="tt-cpicker__dot"></span></div>
            </div>
            <div class="tt-cpicker__preview"><i></i></div>
          </div>
          <div class="tt-cpicker__fields">
            <button type="button" class="tt-cpicker__mode"><span class="tt-cpicker__mode-text">Hex</span><svg viewBox="0 0 10 10" width="10" height="10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <div class="tt-cpicker__modes"></div>
            <div class="tt-cpicker__input"></div>
          </div>
          <div class="tt-cpicker__section">
            <div class="tt-cpicker__label">最近使用颜色</div>
            <div class="tt-cpicker__grid tt-cpicker__recent"></div>
          </div>
          <div class="tt-cpicker__section">
            <div class="tt-cpicker__label">系统预设颜色</div>
            <div class="tt-cpicker__grid tt-cpicker__presets"></div>
          </div>
        `;
        panel = el;

        const sv = el.querySelector(".tt-cpicker__sv");
        const svDot = el.querySelector(".tt-cpicker__sv-dot");
        const hue = el.querySelector(".tt-cpicker__hue");
        const hueDot = hue.querySelector(".tt-cpicker__dot");
        const alphaBar = el.querySelector(".tt-cpicker__alpha");
        const alphaDot = alphaBar.querySelector(".tt-cpicker__dot");
        const previewFill = el.querySelector(".tt-cpicker__preview > i");
        const modeBtn = el.querySelector(".tt-cpicker__mode");
        const modeText = el.querySelector(".tt-cpicker__mode-text");
        const modesEl = el.querySelector(".tt-cpicker__modes");
        const inputEl = el.querySelector(".tt-cpicker__input");
        const recentEl = el.querySelector(".tt-cpicker__recent");
        const presetsEl = el.querySelector(".tt-cpicker__presets");
        /* 数值输入框：Hex 一个、RGB / HSL 三个，随模式重建；透明度那一格也在同一个框内 */
        let inputs = [];
        let alphaEl = null;

        modesEl.innerHTML = [
          ["hex", "Hex"],
          ["rgb", "RGB"],
          ["hsl", "HSL"],
        ]
          .map(
            ([v, t]) =>
              `<div class="tt-cpicker__mode-item" data-mode="${v}">${t}</div>`
          )
          .join("");

        /* 每一格该显示什么：Hex 只有一格（不含 # —— # 是框内静态前缀）*/
        const valueOf = (idx) => {
          const rgb = rgbaOf(work);
          if (mode === "rgb") return String([rgb.r, rgb.g, rgb.b][idx]);
          if (mode === "hsl") {
            const hsl = rgbToHsl(rgb);
            return [
              String(Math.round(hsl.h)),
              Math.round(hsl.s * 100) + "%",
              Math.round(hsl.l * 100) + "%",
            ][idx];
          }
          return rgbaToCss({ r: rgb.r, g: rgb.g, b: rgb.b, a: 1 }).slice(1);
        };

        const applyRgb = (rgb) => {
          const hsv = rgbToHsv(rgb);
          work.h = hsv.h;
          work.s = hsv.s;
          work.v = hsv.v;
          render();
          emit(false);
        };

        /* 数值栏改动：按当前模式把格子里内容合回颜色。
           只改色相 / 饱和度 / 明度 —— 透明度是独立的一维，
           唯独 Hex 里显式写了 4 / 8 位时才连透明度一起改。 */
        const onValueInput = () => {
          if (mode === "hex") {
            const digits = String(inputs[0].value).trim().replace(/^#+/, "");
            const parsed = parseColor("#" + digits);
            if (!parsed) return;
            if (digits.length === 4 || digits.length === 8) work.a = parsed.a;
            applyRgb(parsed);
            return;
          }
          const nums = inputs.map((input) =>
            parseFloat(String(input.value).replace(/[^\d.]/g, ""))
          );
          if (nums.some((n) => isNaN(n))) return;
          applyRgb(
            mode === "rgb"
              ? { r: clamp255(nums[0]), g: clamp255(nums[1]), b: clamp255(nums[2]) }
              : hslToRgb(nums[0], clamp01(nums[1] / 100), clamp01(nums[2] / 100))
          );
        };

        /* 按模式重建数值输入框。整行是「一个框、里面几格」：
             · Hex：# 是框内的静态前缀（不可选中，复制只拿到后面的值）+ 一格数值；
             · RGB / HSL：三格等宽数值；
             · 末尾一刀分隔线之后是透明度那一格，再跟一个 % —— 都在同一个框里。 */
        const buildInputs = () => {
          inputEl.innerHTML = "";
          inputs = [];
          alphaEl = null;
          if (mode === "hex") {
            const prefix = document.createElement("span");
            prefix.className = "tt-cpicker__prefix";
            prefix.textContent = "#";
            inputEl.appendChild(prefix);
          }
          const count = mode === "hex" ? 1 : 3;
          for (let i = 0; i < count; i++) {
            if (i) {
              const sep = document.createElement("span");
              sep.className = "tt-cpicker__sep";
              inputEl.appendChild(sep);
            }
            const input = document.createElement("input");
            input.type = "text";
            input.className = "tt-cpicker__cell";
            input.spellcheck = false;
            input.autocomplete = "off";
            input.addEventListener("input", onValueInput);
            input.addEventListener("keydown", (e) => {
              if (e.key === "Enter") input.blur();
            });
            input.addEventListener("blur", () => {
              render();
              commit();
            });
            inputEl.appendChild(input);
            inputs.push(input);
          }

          const bar = document.createElement("span");
          bar.className = "tt-cpicker__sep";
          inputEl.appendChild(bar);

          alphaEl = document.createElement("input");
          alphaEl.type = "text";
          alphaEl.className = "tt-cpicker__alpha-value";
          alphaEl.spellcheck = false;
          alphaEl.autocomplete = "off";
          alphaEl.inputMode = "numeric";
          alphaEl.addEventListener("input", () => {
            applyAlpha();
            render();
            emit(false);
          });
          alphaEl.addEventListener("keydown", (e) => {
            if (e.key === "Enter") alphaEl.blur();
          });
          alphaEl.addEventListener("blur", () => {
            applyAlpha();
            render();
            commit();
          });
          inputEl.appendChild(alphaEl);

          const unit = document.createElement("span");
          unit.className = "tt-cpicker__unit";
          unit.textContent = "%";
          inputEl.appendChild(unit);
        };

        /* 把 work 铺到面板上。正在编辑的输入框跳过 —— 否则打到一半就被改写，
           光标还会跳到最后 */
        const render = () => {
          const rgb = rgbaOf(work);
          const css = rgbaToCss(rgb);
          sv.style.setProperty("--tt-cpicker-hue", `hsl(${work.h}, 100%, 50%)`);
          svDot.style.left = work.s * 100 + "%";
          svDot.style.top = (1 - work.v) * 100 + "%";
          hueDot.style.left = (work.h / 360) * 100 + "%";
          alphaBar.style.setProperty(
            "--tt-cpicker-alpha",
            `hsl(${work.h}, 100%, 50%)`
          );
          alphaDot.style.left = work.a * 100 + "%";
          previewFill.style.background = css;
          triggerFill.style.background = css;
          trigger.dataset.color = css;
          inputs.forEach((input, i) => {
            if (document.activeElement !== input) input.value = valueOf(i);
          });
          if (alphaEl && document.activeElement !== alphaEl) {
            alphaEl.value = String(Math.round(work.a * 100));
          }
        };

        /* 色块行：色块底是棋盘格（透明色也能看出来），填色层用颜色本身 */
        const paintChips = (container, colors, emptyText) => {
          container.innerHTML = "";
          if (!colors.length) {
            container.innerHTML = `<span class="tt-cpicker__empty">${emptyText}</span>`;
            return;
          }
          colors.forEach((c) => {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "tt-cpicker__chip";
            chip.title = c;
            chip.innerHTML = `<i style="background:${escapeHtml(c)}"></i>`;
            chip.addEventListener("click", () => {
              /* 走 commit：点了预设就算「用过这个颜色」，要进最近使用 */
              setColor(c);
              render();
              commit();
            });
            container.appendChild(chip);
          });
        };

        const renderRecent = () => {
          paintChips(recentEl, (this.data && this.data.recentColors) || [], "暂无");
        };

        /* 回抛节流：拖动中每 90ms 一次，其余场合强制立即发出 */
        const emit = (force) => {
          if (typeof options.onChange !== "function") return;
          const now = Date.now();
          if (!force && now - lastEmit < 90) {
            if (!emitTimer) {
              emitTimer = window.setTimeout(() => {
                emitTimer = 0;
                lastEmit = Date.now();
                options.onChange(cssOf(work));
              }, 90);
            }
            return;
          }
          lastEmit = now;
          options.onChange(cssOf(work));
        };

        /* 一次改色的收尾：入「最近使用」+ 确保最终值回抛 */
        const commit = () => {
          if (emitTimer) {
            clearTimeout(emitTimer);
            emitTimer = 0;
          }
          this._pushRecentColor(cssOf(work));
          renderRecent();
          emit(true);
        };

        /* 按住拖动改值：SV 面板给两轴，色相 / 透明度条只用横轴 */
        const bindDrag = (target, onPick) => {
          const pick = (e) => {
            const r = target.getBoundingClientRect();
            onPick(
              clamp01((e.clientX - r.left) / (r.width || 1)),
              clamp01((e.clientY - r.top) / (r.height || 1))
            );
          };
          target.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            try {
              target.setPointerCapture(e.pointerId);
            } catch (err) {}
            const move = (ev) => {
              pick(ev);
              render();
              emit(false);
            };
            move(e);
            const up = () => {
              target.removeEventListener("pointermove", move);
              target.removeEventListener("pointerup", up);
              target.removeEventListener("pointercancel", up);
              render();
              commit();
            };
            target.addEventListener("pointermove", move);
            target.addEventListener("pointerup", up);
            target.addEventListener("pointercancel", up);
          });
        };

        bindDrag(sv, (x, y) => {
          work.s = x;
          work.v = 1 - y;
        });
        bindDrag(hue, (x) => {
          work.h = x * 360;
        });
        bindDrag(alphaBar, (x) => {
          work.a = x;
        });

        /* 透明度输入框：填 0~100 的百分数（框里末尾带 % 单位）。
           监听在 buildInputs 里随格子一起挂 —— 那格是重建出来的。 */
        const applyAlpha = () => {
          const n = parseFloat(String(alphaEl.value).replace(/[^\d.]/g, ""));
          work.a = isNaN(n) ? 1 : clamp01(n / 100);
        };

        /* 模式切换：默认 Hex。换模式即换一套输入控件（1 格 / 3 格），
           所以要重建后再刷一遍数值 */
        const setMode = (m) => {
          mode = m === "rgb" || m === "hsl" ? m : "hex";
          modeText.textContent =
            mode === "rgb" ? "RGB" : mode === "hsl" ? "HSL" : "Hex";
          modesEl.classList.remove("open");
          modeBtn.classList.remove("open");
          modesEl.querySelectorAll(".tt-cpicker__mode-item").forEach((i) => {
            i.classList.toggle("active", i.getAttribute("data-mode") === mode);
          });
          buildInputs();
          render();
        };
        modeBtn.addEventListener("click", () => {
          const willOpen = !modesEl.classList.contains("open");
          modesEl.classList.toggle("open", willOpen);
          /* 按钮上的箭头跟着翻（过渡写在 CSS 里） */
          modeBtn.classList.toggle("open", willOpen);
        });
        modesEl.addEventListener("click", (e) => {
          const item = e.target.closest("[data-mode]");
          if (item) setMode(item.getAttribute("data-mode"));
        });
        /* 点面板里别处就收起模式菜单（面板整体靠外点关闭，菜单没必要跟着一起收） */
        el.addEventListener("pointerdown", (e) => {
          if (e.target.closest(".tt-cpicker__mode")) return;
          if (e.target.closest(".tt-cpicker__modes")) return;
          modesEl.classList.remove("open");
          modeBtn.classList.remove("open");
        });

        document.body.appendChild(el);

        const place = () => {
          const r = trigger.getBoundingClientRect();
          const w = el.offsetWidth;
          const h = el.offsetHeight;
          const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
          let top = r.bottom + 6;
          if (top + h > window.innerHeight - 8) {
            const up = r.top - h - 6;
            top = up >= 8 ? up : Math.max(8, window.innerHeight - h - 8);
          }
          el.style.left = left + "px";
          el.style.top = top + "px";
        };

        hDocDown = (e) => {
          if (panel.contains(e.target) || trigger.contains(e.target)) return;
          close();
        };
        /* ESC 只收面板，不往下传 —— 否则这一下会顺手把设置弹窗一起关掉。
           挂在 window 的捕获阶段，比两个弹窗注册在 document 上的监听更早拿到事件。 */
        hKeyDown = (e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          e.preventDefault();
          close();
        };
        /* 弹窗内滚动 / 改窗口大小后，面板的 fixed 坐标就对不上色块了，直接收起 */
        hViewport = () => close();

        window.addEventListener("keydown", hKeyDown, true);
        document.addEventListener("pointerdown", hDocDown, true);
        window.addEventListener("scroll", hViewport, true);
        window.addEventListener("resize", hViewport);

        setMode("hex");
        render();
        renderRecent();
        paintChips(presetsEl, COLOR_PRESETS, "");
        place();
        trigger.classList.add("open");
      };

      const close = () => {
        if (!panel) return;
        /* 输入框还聚焦着就先让它失焦 —— blur 会走 commit，
           否则「刚打完颜色就直接点别处」这一笔会被关面板吞掉 */
        const active = document.activeElement;
        if (active && panel.contains(active) && typeof active.blur === "function") {
          active.blur();
        }
        /* 拖动中攒着的那一次回抛也不能丢 */
        if (emitTimer) {
          clearTimeout(emitTimer);
          emitTimer = 0;
          if (typeof options.onChange === "function") options.onChange(cssOf(work));
        }
        window.removeEventListener("keydown", hKeyDown, true);
        document.removeEventListener("pointerdown", hDocDown, true);
        window.removeEventListener("scroll", hViewport, true);
        window.removeEventListener("resize", hViewport);
        panel.remove();
        panel = null;
        hDocDown = null;
        hKeyDown = null;
        hViewport = null;
        trigger.classList.remove("open");
        if (this._closeColorPicker === close) this._closeColorPicker = null;
      };

      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        if (panel) {
          close();
          return;
        }
        /* 这个色块可能只是「显示」用的（指标绑了类型时就是这样，颜色由类型决定），
           要不要弹面板交给调用方定 —— 返回 false 就当按了一下，什么也不开 */
        if (typeof options.canOpen === "function" && options.canOpen(trigger) === false) return;
        /* 同时只留一个面板 */
        if (typeof this._closeColorPicker === "function") this._closeColorPicker();
        open();
        this._closeColorPicker = close;
      });

      return { setColor };
    }

    /* 记一笔「最近使用颜色」：最多 RECENT_COLOR_MAX 条，重复的挪到最前。
       只改内存并标脏（与 _saveTypes 同策略），落盘统一等关窗 / 卸载。 */
    _pushRecentColor(color) {
      const rgba = parseColor(color);
      if (!rgba || !this.data) return;
      /* 统一成规范写法（小写、不透明只留 6 位），免得同一个色以两种形式重复占位 */
      const key = rgbaToCss(rgba);
      const list = (this.data.recentColors || []).filter(
        (c) => String(c).toLowerCase() !== key.toLowerCase()
      );
      list.unshift(key);
      this.data.recentColors = list.slice(0, RECENT_COLOR_MAX);
      this._typesDirty = true;
    }

    /* 构造一个开关（label + checkbox + 滑块 span） */
    _buildToggle(value, onChange) {
      const label = document.createElement("label");
      label.className = "tt-toggle";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "tt-toggle__input";
      input.checked = value;
      const slider = document.createElement("span");
      slider.className = "tt-toggle__slider";
      label.appendChild(input);
      label.appendChild(slider);
      if (typeof onChange === "function") {
        input.addEventListener("change", () => onChange(input.checked));
      }
      return label;
    }

    /* 打开「类型管理」弹窗，复用 _buildTypeSettings() 内容；支持拖拽移动 */
    _openTypesManagerModal(onClose) {
      /* 同时只允许一个实例 */
      if (this._typesModal) {
        this._typesModal.remove();
        this._typesModal = null;
      }
      const modal = document.createElement("div");
      modal.className = "tt-modal";
      modal.innerHTML = `
        <div class="tt-modal__backdrop"></div>
        <div class="tt-modal__panel">
          <div class="tt-modal__header">
            <span class="tt-modal__header-title">类型管理</span>
            <button class="tt-modal__close" type="button" aria-label="关闭">×</button>
          </div>
          <div class="tt-modal__body"></div>
        </div>
      `;
      const body = modal.querySelector(".tt-modal__body");
      body.appendChild(this._buildTypeSettings());

      const panel = modal.querySelector(".tt-modal__panel");
      const header = modal.querySelector(".tt-modal__header");

      /* 拖拽移动：在标题栏按住拖动；面板改用 fixed 定位以记录偏移量 */
      let dragging = false;
      let startX = 0, startY = 0, baseLeft = 0, baseTop = 0;

      const ensurePositioned = () => {
        if (panel.style.position === "fixed") return;
        const r = panel.getBoundingClientRect();
        panel.style.position = "fixed";
        panel.style.margin = "0";
        panel.style.left = r.left + "px";
        panel.style.top = r.top + "px";
      };

      const onMove = (e) => {
        if (!dragging) return;
        let nx = baseLeft + (e.clientX - startX);
        let ny = baseTop + (e.clientY - startY);
        const w = panel.offsetWidth;
        const h = panel.offsetHeight;
        nx = Math.max(8, Math.min(nx, window.innerWidth - w - 8));
        ny = Math.max(8, Math.min(ny, window.innerHeight - h - 8));
        panel.style.left = nx + "px";
        panel.style.top = ny + "px";
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        header.classList.remove("tt-modal__header--dragging");
        document.body.style.userSelect = "";
      };

      header.addEventListener("mousedown", (e) => {
        /* 点到关闭按钮时不触发拖拽 */
        if (e.target.closest(".tt-modal__close")) return;
        ensurePositioned();
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        baseLeft = panel.getBoundingClientRect().left;
        baseTop = panel.getBoundingClientRect().top;
        header.classList.add("tt-modal__header--dragging");
        document.body.style.userSelect = "none";
        e.preventDefault();
      });
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);

      const close = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.removeEventListener("keydown", onKey, true);
        /* 取色面板挂在 body 上，不随弹窗一起销毁，得手动收掉 */
        if (typeof this._closeColorPicker === "function") this._closeColorPicker();
        modal.remove();
        if (this._typesModal === modal) this._typesModal = null;
        /* 关窗前把攒着的改动落盘，免得防抖还没到点就被关掉 */
        this._flushTypes();
        /* 关窗后通知调用方（例如日历标签页需要重绘以反映类型 / 颜色的变动） */
        if (typeof onClose === "function") {
          try {
            onClose();
          } catch (e) {
            console.warn(`${NAME}：类型管理关闭回调失败`, e);
          }
        }
      };

      /* ESC 关闭 */
      const onKey = (e) => {
        if (e.key === "Escape") close();
      };
      document.addEventListener("keydown", onKey, true);

      modal.querySelector(".tt-modal__backdrop").addEventListener("click", close);
      modal.querySelector(".tt-modal__close").addEventListener("click", close);

      document.body.appendChild(modal);
      /* 打开即接管为 fixed 定位，避免首次拖动时跳一下 */
      ensurePositioned();
      this._typesModal = modal;
    }

    /* ===================== 指标（从记录内容里抽数值画折线） =====================
       读写规则一句话：**只读记录，只写设置**。
         · 读：记录（date / content）+ 设置里的指标表，全是纯函数，好做单测；
         · 写：只写 data.metricGroups（插件设置），不碰文档、不加块属性。
       所以指标随时可以删，卸载插件后用户的笔记里不会多出任何东西。
       指标段位按「大类 → 指标 → 尺度」三层看：大类是一屏一组指标，
       尺度（日 / 周 / 月）是同一份数据换粒度，分线（空腹 / 餐后）是同一指标的另一维。
       ─────────────────────────────────────────────────────────── */

    /* 当前生效的指标：扁平化成 [{group, metric}]，组名空着时归到「未归类」。
       每次读都重新归一化 —— 指标表很小（几个到几十个），省掉一套缓存失效逻辑，
       改了设置立刻就用新的。 */
    _metrics() {
      const out = [];
      (this.data.metricGroups || []).forEach((g) => {
        (g.items || []).forEach((i) => {
          const metric = normMetric(i);
          /* 名称留空就跟随匹配词里第一个词 —— 这样「只填一个匹配词」的指标
             也能在指标页正常显示，不用逼用户先起名 */
          const name = metric.name || metricKw(metric.match)[0] || "";
          if (name) {
            out.push({
              group: (g.name || "").trim() || "未归类",
              /* 颜色在这里一次性换成「生效色」（绑了类型就跟类型色）。
                 折线 / 面积 / 图例 / 卡头色点全都读 metric.color ——
                 只在这一处换，下游就都跟着走了，不必逐个改。 */
              metric: Object.assign({}, metric, { name, color: this._metricColorOf(metric) }),
            });
          }
        });
      });
      return out;
    }

    /* 指标实际生效的颜色。绑了类型就跟类型的颜色 —— 类型是「归类」，
       它的配色在整个插件里是同一套，指标挂上去自然也该是那个色；
       没绑类型时，才是这个指标自己挑的色。
       类型在类型管理里被删掉或改了名就退回自己存的那个色，
       不至于因为删了一个类型，整张卡突然变成一片灰。 */
    _metricColorOf(metric) {
      const m = metric || {};
      return this._typeColorOf(m.type) || m.color || DEFAULT_TYPE_COLOR;
    }

    /* 卡片上临时切过的尺度优先，否则用指标自己配的默认尺度 */
    _metricScaleOf(metric) {
      const t = this._calTabMetricScale ? this._calTabMetricScale[metric.name] : "";
      return METRIC_SCALES.some((o) => o.value === t) ? t : metric.scale;
    }

    /* 指标只认「记录」，不认「文档」数据源 —— 文档的 content 是标题，没有数值可取。
       所以这里不看设置里的数据源，直接问记录那份缓存；还没加载过就先补一次，
       回来后再重绘指标段位（首屏因此不会空着）。 */
    _metricRecords() {
      if (Array.isArray(this._lifelogDockCache)) return this._lifelogDockCache;
      if (!this._metricLoading) {
        this._metricLoading = true;
        this._queryLifeLogDockRecords()
          .then((records) => {
            this._lifelogDockCache = records || [];
            this._lifelogDockCacheTime = Date.now();
            /* 指标视图与「习惯工作台」都要用这份数据：谁在看就刷新谁 ——
               习惯工作台开着时，首屏也要能把折线补上（否则要等手动刷新）。 */
            if (
              this._calTabView === "metric" ||
              this._calTabView === "board"
            )
              this._refreshCalendarTabs();
          })
          .catch((e) => console.warn(`${NAME}：指标数据加载失败`, e))
          .finally(() => {
            this._metricLoading = false;
          });
      }
      return [];
    }

    /* ===================== 回顾（工作台的一个分类）=====================
       工作台「回顾」分类那两张卡：上面从历史记录里随机挑几条，下面按年看分布。
       取数走 _reviewSourceRecords()（底层是 _metricRecords()，
       固定读记录、不看「文档」数据源），
       理由与指标视图相同 —— 文档的 content 是标题，回顾一串标题没有意义。 */

    /* 卡片是否显示（设置里那个开关，默认开） */
    _reviewOn() {
      return !(this.data && this.data.reviewOn === false);
    }

    /* 一次挑几条 */
    _reviewCount() {
      return normReviewCount(this.data && this.data.reviewCount);
    }

    /* 从多长的历史里挑 */
    _reviewScope() {
      return normReviewScope(this.data && this.data.reviewScope);
    }

    /* 回顾正文默认是否展开全文。默认折叠（只看三行摘要）。
       这是"默认值"，不是每条的实时状态：手动点开 / 收起的条目仍然以点击为准，
       重绘（换一批、切页）后才回到这里配置的默认。 */
    _reviewExpandDefault() {
      return !!(this.data && this.data.reviewExpandDefault === true);
    }

    /* 多久换一批（每天 / 每三天 / 每周 / 每月） */
    _reviewCadence() {
      return normReviewCadence(this.data && this.data.reviewCadence);
    }

    /* 自定义周期：每 N 天换一批（仅 cadence === "custom" 时生效） */
    _reviewCadenceDays() {
      return normReviewCadenceDays(this.data && this.data.reviewCadenceDays);
    }

    /* 自定义范围：往回看 N 天（仅 scope === "custom" 时生效） */
    _reviewScopeDays() {
      return normReviewScopeDays(this.data && this.data.reviewScopeDays);
    }

    /* 三项各自的人话标签：设置行右侧、弹窗标题与摘要共用，
       避免「每周 / 每 10 天」这类文案散落在三处各写一份。 */
    _reviewCadenceLabel() {
      const cadenceMap = { day: "每天", "3d": "每三天", week: "每周", month: "每月" };
      return this._reviewCadence() === "custom"
        ? `每 ${this._reviewCadenceDays()} 天`
        : cadenceMap[this._reviewCadence()] || "每天";
    }

    _reviewScopeLabel() {
      const scopeMap = { "1y": "近一年", "3y": "近三年", all: "全部" };
      return this._reviewScope() === "custom"
        ? `近 ${this._reviewScopeDays()} 天`
        : scopeMap[this._reviewScope()] || "全部";
    }

    /* 当前这一批所属的周期。
       返回的 key 同时干两件事：当随机种子的一部分（同周期同一批稳定），
       以及判断"换批序号该不该归零"（周期变了就归零）。
       label 直接铺在卡头，说清"这一批是哪一段的"。 */
    _reviewPeriod() {
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const todayKey = this._calKey(today);
      const md = (d) => `${d.getMonth() + 1}月${d.getDate()}日`;
      const cadence = this._reviewCadence();
      if (cadence === "week") {
        const start = this._calTabWeekStartDate(today);
        const end = new Date(start);
        end.setDate(end.getDate() + 6);
        return {
          key: `w${this._calKey(start)}`,
          label: `本周 · ${md(start)} - ${md(end)}`,
          unit: "周",
          todayKey,
        };
      }
      if (cadence === "month") {
        return {
          key: `m${todayKey.slice(0, 7)}`,
          label: `本月 · ${today.getFullYear()}年${today.getMonth() + 1}月`,
          unit: "月",
          todayKey,
        };
      }
      if (cadence === "3d") {
        /* 按「距 1970 的天数 / 3」分块：滚动三天，不跟自然周对齐
           （周已经有自己的档，不必再造一个"周一起算的三天"）。 */
        const epoch = Math.floor(
          Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / 86400000
        );
        const idx = Math.floor(epoch / 3);
        const start = new Date(today);
        start.setDate(start.getDate() - (epoch - idx * 3));
        const end = new Date(start);
        end.setDate(end.getDate() + 2);
        return {
          key: `d3-${idx}`,
          label: `这三天 · ${md(start)} - ${md(end)}`,
          unit: "三天",
          todayKey,
        };
      }
      if (cadence === "custom") {
        /* 自定义：每 N 天一个滚动块，按「距 1970 的天数 / N」分块。
           不跟自然日 / 周 / 月对齐 —— 用户填的是"每几天换一批"，
           对齐到自然周反而会让最后一块忽长忽短。 */
        const n = this._reviewCadenceDays();
        const epoch = Math.floor(
          Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / 86400000
        );
        const idx = Math.floor(epoch / n);
        const start = new Date(today);
        start.setDate(start.getDate() - (epoch - idx * n));
        const end = new Date(start);
        end.setDate(end.getDate() + n - 1);
        return {
          key: `cd${n}-${idx}`,
          label: `每 ${n} 天 · ${md(start)} - ${md(end)}`,
          unit: `${n} 天`,
          todayKey,
        };
      }
      return { key: `d${todayKey}`, label: `今天 · ${md(today)}`, unit: "天", todayKey };
    }

    /* 回顾的候选池：今天之前的记录，按「回顾范围」收窄。
       几条刻意的取舍：
         · 排除今天 —— 今天刚写的还没到回看的时候；
         · 只要内容非空 —— 空内容的记录翻出来只有一行时间，没有回看价值；
         · 范围按「距今天数」算，不按自然年 —— 「近一年」对 12 月 31 日
           和 1 月 1 日应该是同一个长度，按年份切会在年初突然只剩几天。
       ignoreScreen = true 时跳过顶栏那排筛选 —— 侧栏 Dock 没有那排芯片，
       跟着筛会让侧栏莫名其妙只剩一类记录（详见 _buildLifeLogDockReviewHtml）。 */
    _reviewPool(ignoreScreen) {
      /* 顶栏的类型筛选 / 「只看任务」也管这一张卡：
         工作台上其它记录类卡片都跟着筛，回顾卡要是照旧全量翻，
         筛了「阅读」却在回顾里看见「记录」，读起来就像筛错了。 */
      const all = this._reviewSourceRecords(ignoreScreen);
      const now = new Date();
      const todayKey = this._calKey(now);
      if (!Array.isArray(all) || !all.length) return { pool: [], todayKey };
      const scope = this._reviewScope();
      let fromKey = "";
      if (scope === "1y" || scope === "3y") {
        const from = new Date(now);
        from.setFullYear(from.getFullYear() - (scope === "1y" ? 1 : 3));
        fromKey = this._calKey(from);
      } else if (scope === "custom") {
        const from = new Date(now);
        from.setDate(from.getDate() - this._reviewScopeDays());
        fromKey = this._calKey(from);
      }
      const pool = all.filter((r) => {
        if (!r || !r.date) return false;
        /* 只认 YYYY-MM-DD：坏日期参与字符串比较会把整池筛空 */
        if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return false;
        if (r.date >= todayKey) return false;
        if (fromKey && r.date < fromKey) return false;
        return String(r.content == null ? "" : r.content).trim() !== "";
      });
      return { pool, todayKey };
    }

    /* 回顾的取数：记录那份缓存（与指标同理，文档数据源的 content 是标题，
       翻标题没有意义），再按顶栏选中的类型 / 只看任务收窄。
       筛选逻辑与 _calTabFilteredRecords 同一口径，只是数据源固定为记录。
       ignoreScreen = true 时不做那两道筛选（侧栏 Dock 用，那里没有筛选入口）。 */
    _reviewSourceRecords(ignoreScreen) {
      const all = this._metricRecords();
      if (!Array.isArray(all) || !all.length) return [];
      if (ignoreScreen) return all;
      const picked = this._calTabTypeFilter;
      const hasTypeFilter = !!(picked && picked.size);
      const taskOnly = !!this._calTabTaskOnly && this._taskTypes().length > 0;
      if (!hasTypeFilter && !taskOnly) return all;
      return all.filter((r) => {
        if (!r) return false;
        if (taskOnly && !this._isTaskRecord(r)) return false;
        if (hasTypeFilter && !picked.has(String(r.type || "").trim())) return false;
        return true;
      });
    }

    /* 「同期」的容差（天）：周期越长，允许的日期偏差越大。
       每天 = 同月同日；三天 = 前后各 1 天；每周 = 前后各 3 天；
       每月 = 前后各 15 天。这样"去年这一周"能真的捞出整周，
       而不是只有恰好同月同日的那一天。 */
    _reviewSameTolerance() {
      const c = this._reviewCadence();
      return c === "month" ? 15 : c === "week" ? 3 : c === "3d" ? 1 : 0;
    }

    /* 挑出这一批要回顾的那几条。
       顺序：先取「往年同期」，不够再从池子里随机补齐。
       随机走 seededRandom，种子 = 周期 key + 换批序号 —— 所以
         · 同一周期、同一批序号，刷新多少次都是同一组（不会一晃就变）；
         · 点「换一批」把序号 +1，才换一组；
         · 周期换了（跨天 / 跨周 / 跨月），序号自动归零、重新起一批。 */
    _reviewPicks(ignoreScreen) {
      const { pool, todayKey } = this._reviewPool(ignoreScreen);
      const period = this._reviewPeriod();
      const n = this._reviewCount();
      if (!pool.length)
        return { picks: [], todayKey, poolSize: 0, period };
      /* 换批序号按周期计：上个周期点过几次「换一批」不该带到这一批 ——
         否则一进新周期看到的就不是"这一批"，而是接着上一批的序号。
         所以序号旁边存一个周期 key，key 变了就归零。 */
      const round =
        this._reviewRoundDay === period.key
          ? Math.max(0, Math.round(Number(this._reviewRound) || 0))
          : 0;
      /* 往年同期：同月同日（按周期放宽成前后几天），且必须是往年的记录 ——
         不加年份这一条的话，"每月"档会把上个月的记录也算成同期。 */
      const tol = this._reviewSameTolerance();
      const doy = mdToDoy(todayKey.slice(5));
      const year = todayKey.slice(0, 4);
      const sameDay = pool.filter((r) => {
        if (r.date.slice(0, 4) >= year) return false;
        const d = mdToDoy(r.date.slice(5));
        if (d < 0 || doy < 0) return false;
        /* 跨年边界（1 月 1 日往前、12 月 31 日往后）按 365 天折回，
           否则"每月 ±15 天"在元旦那几天会突然一条都捞不到 */
        let diff = Math.abs(d - doy);
        if (diff > 182) diff = 365 - diff;
        return diff <= tol;
      });
      const picked = [];
      const used = new Set();
      const take = (r) => {
        if (!r || used.has(r.id)) return;
        used.add(r.id);
        picked.push(r);
      };
      /* 第一轮：同期里按种子打散后取（同期可能有好几年的记录）。
         **只在第一批（round 0）优先同期**：同期够 n 条时，如果每一批都先塞满同期，
         「换一批」就永远只能在同样那几条里换顺序（再按日期排一下，连顺序都一样），
         点了像没反应。所以换过批之后就放开手，从全池里随机 —— 这也正好是
         「今天先看那年今日，想看别的就再抽一次」的读法。 */
      if (round === 0) {
        const rnd = seededRandom(reviewSeed(`${period.key}#0#same`));
        seededShuffle(sameDay, rnd).forEach((r) => {
          if (picked.length < n) take(r);
        });
      }
      /* 第二轮：还不够就从全池补齐。同样用种子洗牌，
         保证「同一周期同一批」的结果稳定。 */
      if (picked.length < n) {
        const rnd2 = seededRandom(reviewSeed(`${period.key}#${round}#rest`));
        seededShuffle(
          pool.filter((r) => !used.has(r.id)),
          rnd2
        ).forEach((r) => {
          if (picked.length < n) take(r);
        });
      }
      /* 展示顺序按日期 + 时间倒序（最近的在前），读起来比随机顺序自然 */
      picked.sort((a, b) =>
        `${b.date} ${b.time || ""}`.localeCompare(`${a.date} ${a.time || ""}`)
      );
      return { picks: picked, todayKey, poolSize: pool.length, period };
    }

    /* 回顾池的类型构成：把「回顾范围」里的旧记录按类型数一遍。
       不统计当前抽到的三五条 —— 那几条太少，环形图会变成"这一批恰好是
       什么类型"，而不是"我的旧记录都写了些什么"。这里用整个候选池，
       和工作台「类型分布」是同一套读法，但口径固定在回顾池上。 */
    _reviewTypeMix(ignoreScreen) {
      const { pool } = this._reviewPool(ignoreScreen);
      const counts = new Map();
      (pool || []).forEach((r) => {
        if (!r) return;
        const name = String(r.type || "").trim() || "未分类";
        counts.set(name, (counts.get(name) || 0) + 1);
      });
      const rows = Array.from(counts.entries())
        .map(([name, cnt]) => ({
          name,
          cnt,
          color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
        }))
        .sort(
          (a, b) =>
            b.cnt - a.cnt || a.name.localeCompare(b.name, "zh-CN")
        );
      return { rows, total: pool.length };
    }

    /* 回顾里的紧凑环形图：左边一圈占比，右边类型图例。
       类型太多时只列前几类，其余并成「其他」—— 图例是拿来扫一眼的，
       不是把类型管理表原样搬过来；悬停仍能看到每一类的真实条数。
       compact = true 给侧栏用：圆更小、图例单列（窄栏两列会把名字截断）。 */
    _reviewMixHtml(ignoreScreen, compact) {
      const { rows, total } = this._reviewTypeMix(ignoreScreen);
      if (!total || !rows.length) return "";
      const keep = compact ? 4 : 5;
      let shown = rows.slice(0, keep);
      const rest = rows.slice(keep);
      if (rest.length) {
        shown = shown.concat({
          name: `其他 ${rest.length} 类`,
          cnt: rest.reduce((s, t) => s + t.cnt, 0),
          color: "var(--b3-theme-on-surface-light)",
        });
      }
      const S = 96;
      const C = S / 2;
      const R = 36;
      const CIRC = 2 * Math.PI * R;
      const gap = shown.length > 1 ? 2 : 0;
      let acc = 0;
      const segs = shown
        .map((t) => {
          const frac = t.cnt / total;
          const len = Math.max(0, frac * CIRC - gap);
          const seg = `<circle cx="${C}" cy="${C}" r="${R}" fill="none" stroke="${escapeHtml(
            t.color
          )}" stroke-width="12" stroke-dasharray="${len.toFixed(2)} ${(
            CIRC - len
          ).toFixed(2)}" stroke-dashoffset="${(-acc).toFixed(
            2
          )}" data-tip="${escapeHtml(
            `${t.name} · ${t.cnt} 条 · ${(frac * 100).toFixed(1)}%`
          )}"></circle>`;
          acc += frac * CIRC;
          return seg;
        })
        .join("");
      const legend = shown
        .map((t) => {
          const pct = ((t.cnt / total) * 100).toFixed(1);
          return `<span class="north-rv-mix-item" data-tip="${escapeHtml(
            `${t.name} · ${t.cnt} 条 · ${pct}%`
          )}"><i style="background:${escapeHtml(
            t.color
          )}"></i><span class="north-rv-mix-name">${escapeHtml(
            t.name
          )}</span><span class="north-rv-mix-pct">${pct}%</span></span>`;
        })
        .join("");
      return `<div class="north-rv-mix${
        compact ? " north-rv-mix-compact" : ""
      }">
            <div class="north-rv-mix-donut" role="img" aria-label="回顾池类型占比">
                <svg viewBox="0 0 ${S} ${S}">
                    <g transform="rotate(-90 ${C} ${C})">${segs}</g>
                </svg>
                <div class="north-rv-mix-center"><b>${total}</b><span>条</span></div>
            </div>
            <div class="north-rv-mix-legend">${legend}</div>
        </div>`;
    }

    /* 「回顾足迹」那张卡：把候选池按年分桶，画成一组柱。
       为什么值得单开一张，而不是再列一遍记录：上面那张是**随机翻到的几条**，
       这张说的是**池子本身长什么样** —— 哪几年写得勤、哪几年几乎空着。
       两个信息不重叠：抽到的那几条看内容，这张看分布。
       （先试过把「历年同期」逐条列出来，可每天通常只有一条，
       结果和上面那张一字不差，看着像渲染了两次，所以改成看分布。） */
    _reviewFootprint(ignoreScreen) {
      const { pool } = this._reviewPool(ignoreScreen);
      const byYear = new Map();
      pool.forEach((r) => {
        const y = Number(String(r.date).slice(0, 4));
        if (!y) return;
        byYear.set(y, (byYear.get(y) || 0) + 1);
      });
      const years = Array.from(byYear.entries())
        .map(([year, count]) => ({ year, count }))
        .sort((a, b) => a.year - b.year);
      if (!years.length) return { years: [], total: 0, max: 0, first: null };
      const max = years.reduce((m, y) => Math.max(m, y.count), 0);
      /* 最早的一条：足迹卡底部那句「最早一条」，点它直接跳过去 */
      const first = pool
        .slice()
        .sort((a, b) =>
          `${a.date} ${a.time || ""}`.localeCompare(`${b.date} ${b.time || ""}`)
        )[0];
      return { years, total: pool.length, max, first };
    }

    /* 渲染「回顾足迹」。池子为空时返回空串（新用户不该看到一张空柱图）。 */
    _buildReviewFootprintHtml() {
      if (!this._reviewOn()) return "";
      const { years, total, max, first } = this._reviewFootprint();
      if (!years.length) return "";
      /* 年份太多时只画最近 12 根：再往前一根柱子只剩一两个像素，
         读不出差别，反而把卡撑得很宽。省掉的那几年在副标题里交代清楚。 */
      const shown = years.slice(-12);
      const hidden = years.length - shown.length;
      const curYear = new Date().getFullYear();
      /* 横条而不是竖柱：年份通常只有 3~8 个，竖柱铺在整宽的卡里
         要么挤成一堆、要么被拉开到两头，中间空得像缺数据；
         横条天然吃满宽度，年份名也有地方写全（竖柱下面只能塞「23」）。
         读法与「类型时长汇总」那几行一致，同一屏不用换脑子。
         条长走**线性**：这张卡要说的就是"哪年多"，比例失真反而读不出来；
         另给 2% 的底，1 条也留一小段，不至于缩成看不见的线。 */
      const bars = shown
        .map((y) => {
          const w = Math.max(2, Math.round((y.count / max) * 100));
          return `<div class="north-caltab-fp-row${
            y.year === curYear ? " is-cur" : ""
          }" data-tip="${y.year} 年 · ${y.count} 条"><span class="north-caltab-fp-year">${
            y.year
          }</span><span class="north-caltab-fp-track"><i style="width:${w}%"></i></span><span class="north-caltab-fp-num">${
            y.count
          }</span></div>`;
        })
        .join("");
      return `<div class="north-caltab-board-card north-caltab-fp">
            <div class="north-caltab-board-cardhead">
                <span class="north-caltab-board-cardtitle">回顾足迹</span>
                <span class="north-caltab-board-cardsub">${
                  hidden > 0 ? `更早还有 ${hidden} 年 · ` : ""
                }共 ${total} 条 · 跨 ${years.length} 年</span>
            </div>
            <div class="north-caltab-fp-chart">${bars}</div>
            ${
              first
                ? `<div class="north-caltab-fp-foot"><button class="north-caltab-fp-first" type="button" data-caltab-act="reviewopen" data-cal-id="${escapeHtml(
                    first.id || ""
                  )}" data-tip="打开这一条">最早一条 · ${escapeHtml(
                    first.date
                  )}</button></div>`
                : ""
            }
        </div>`;
    }

    /* 「N 年前」这种相对说法：同一年只写「今年」，其余给年数 */
    _reviewAgoLabel(dateKey) {
      const y = Number(String(dateKey || "").slice(0, 4));
      if (!y) return "";
      const diff = new Date().getFullYear() - y;
      if (diff <= 0) return "今年";
      return `${diff} 年前`;
    }

    /* 回顾条目是否展开全文。侧栏与工作台共用同一份状态（按记录 id 记）。 */
    _isReviewExpanded(id) {
      if (!id) return false;
      const key = String(id);
      /* 点过的条目以点击为准；没点过的按设置里的默认值走。 */
      if (this._reviewCollapsed instanceof Set && this._reviewCollapsed.has(key)) {
        return false;
      }
      if (this._reviewExpanded instanceof Set && this._reviewExpanded.has(key)) {
        return true;
      }
      return this._reviewExpandDefault();
    }

    /* 切换某条回顾的展开 / 收起。返回切换后的状态。 */
    _toggleReviewExpanded(id) {
      const key = String(id || "");
      if (!key) return false;
      if (!(this._reviewExpanded instanceof Set)) this._reviewExpanded = new Set();
      if (!(this._reviewCollapsed instanceof Set)) this._reviewCollapsed = new Set();
      const next = !this._isReviewExpanded(key);
      /* 两个集合互斥：记下"这一条用户明确要的状态"，
         这样默认值改了之后，用户手动点过的条目不会被悄悄翻回去。 */
      if (next) {
        this._reviewCollapsed.delete(key);
        this._reviewExpanded.add(key);
      } else {
        this._reviewExpanded.delete(key);
        this._reviewCollapsed.add(key);
      }
      return next;
    }

    /* 展开 / 收起后只改对应条目的 DOM，不整页重绘 ——
       重绘会把滚动位置带回顶部，侧栏和工作台都会“跳一下”。
       侧栏与工作台可能同时开着，所以按记录 id 把两处一起同步。 */
    _syncReviewExpandedDom(id) {
      const key = String(id || "");
      if (!key || typeof document === "undefined") return;
      const expanded = this._isReviewExpanded(key);
      document.querySelectorAll("[data-review-item]").forEach((item) => {
        if (String(item.getAttribute("data-review-id") || "") !== key) return;
        item.classList.toggle("is-expanded", expanded);
        const toggle = item.querySelector("[data-review-toggle]");
        if (toggle) {
          toggle.textContent = expanded ? "收起" : "展开全文";
          toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
        }
      });
    }

    /* 只给「真的被截断」的条目露出「展开全文」。
       内容三行以内就不该多出一行按钮；展开后按钮要留着，变成「收起」。 */
    _syncReviewOverflow(root) {
      if (!root || typeof root.querySelectorAll !== "function") return;
      const measure = () => {
        root.querySelectorAll("[data-review-text]").forEach((text) => {
          const item = text.closest("[data-review-item]");
          if (!item) return;
          if (item.classList.contains("is-expanded")) {
            /* 默认展开时也要判断：三行以内本来就放得下，不该露出「收起」。
               展开后 display 是 block，量不到"被裁掉多少"，
               只能拿全文高度跟三行高度比。 */
            const lh =
              typeof getComputedStyle === "function"
                ? (() => {
                    const cs = getComputedStyle(text);
                    const line = parseFloat(cs.lineHeight);
                    if (Number.isFinite(line) && line > 0) return line;
                    /* line-height: normal 时浏览器按字体大小约 1.2 倍排；
                       这里只用来判断"是否超过三行"，取 1.3 留点余量。 */
                    return (parseFloat(cs.fontSize) || 0) * 1.3;
                  })()
                : 0;
            const threeLines = lh > 0 ? lh * 3 : text.scrollHeight;
            item.classList.toggle(
              "is-expandable",
              text.clientHeight > 0 && text.clientHeight > threeLines + 1
            );
            return;
          }
          /* 标签页 / 侧栏在后台时高度是 0，量不出有没有截断 ——
             这时先不挂按钮，等容器真正可见、有了尺寸再量一次。 */
          const measurable = text.clientHeight > 0;
          const clipped = measurable && text.scrollHeight > text.clientHeight + 1;
          item.classList.toggle("is-expandable", clipped);
        });
      };
      measure();
      /* 每个容器只挂一个观察器（不是每条正文各挂一个）：
         后台标签页 / 收起的侧栏宽度高度为 0，等它展开时补量一次；
         容器被 innerHTML 换掉或卸载时自行断开，不留悬挂监听。 */
      if (root._reviewRO === true) return;
      if (typeof ResizeObserver !== "function") {
        /* 环境不支持：标记一下，别在每次重绘时反复尝试。 */
        root._reviewRO = true;
        return;
      }
      if (root._reviewRO) return;
      const ro = new ResizeObserver(() => {
        if (!root.isConnected) {
          ro.disconnect();
          if (root._reviewRO === ro) root._reviewRO = null;
          return;
        }
        if (root.clientHeight <= 0) return;
        measure();
      });
      root._reviewRO = ro;
      ro.observe(root);
    }

    /* 渲染「回顾」卡。
       关掉开关时不再返回空串 —— 它现在是工作台的一个分类，
       整页空着会像坏了；给一张说明卡，顺手把入口指到设置里。 */
    _buildReviewHtml() {
      if (!this._reviewOn()) {
        return `<div class="north-caltab-board-card north-caltab-review">
            <div class="north-caltab-board-cardhead">
                <span class="north-caltab-board-cardtitle">回顾</span>
            </div>
            <div class="north-caltab-board-empty">回顾关着。去「设置 → 回顾设置」打开，这里就会开始翻旧账。<br><button class="north-caltab-habit-empty-btn" type="button" data-caltab-act="settings" data-settings-group="review">去设置</button></div>
        </div>`;
      }
      const { picks, poolSize, period } = this._reviewPicks();
      const head = `<div class="north-caltab-board-cardhead north-caltab-board-cardhead-ctl">
            <span class="north-caltab-board-cardtitle">回顾</span>
            <span class="north-caltab-board-headctl">
                <span class="north-caltab-board-cardsub">${
                  poolSize ? `${escapeHtml(period.label)} · 共 ${poolSize} 条旧记录` : "还没有可回顾的记录"
                }</span>
                ${
                  poolSize
                    ? `<button class="north-caltab-board-todaymini north-rv-next" type="button" data-caltab-act="reviewnext" data-tip="同一周期内再抽一批旧记录">换一批</button>`
                    : ""
                }
            </span>
        </div>`;
      if (!picks.length) {
        /* 空态分两种：一条旧记录都没有，和"有记录但被筛 / 被范围排掉了"。
           后者要是也说"写几天记录吧"，用户会以为记录丢了。 */
        const hasAny = this._metricRecords().length > 0;
        return `<div class="north-caltab-board-card north-caltab-review">
            ${head}
            <div class="north-caltab-board-empty">${
              hasAny
                ? "这个范围里还没有可回顾的记录，换个类型筛选或把「回顾范围」放宽看看"
                : "写几天记录，这里就会开始翻旧账了"
            }</div>
        </div>`;
      }
      const rows = picks
        .map((r) => {
          const color = this._calRecordColor(r) || DEFAULT_TYPE_COLOR;
          const isTask = this._isTaskRecord(r);
          const done = !!r.done;
          const content = this._brToSpace(r.content);
          const expanded = this._isReviewExpanded(r.id);
          const id = escapeHtml(r.id || "");
          return `<div class="north-caltab-review-item${
            done ? " is-done" : ""
          }${expanded ? " is-expanded" : ""}" role="button" tabindex="0" style="--tt-c:${escapeHtml(
            color
          )}" data-review-item data-review-id="${id}" data-caltab-act="reviewopen" data-cal-id="${id}" data-tip="${escapeHtml(
            `${r.date} ${r.time || ""} · ${r.type || ""}`
          )}">
                <span class="north-caltab-review-date">
                    <b>${escapeHtml(this._reviewAgoLabel(r.date))}</b>
                    <i>${escapeHtml(String(r.date).slice(5))}</i>
                </span>
                <span class="north-caltab-review-body">
                    <span class="north-caltab-review-meta">${
                      /* 只给「已完成」画一枚勾。回顾卡里的方框不可点，
                         画出来会被当成复选框去戳（戳了没反应，像是坏了）；
                         一枚勾只表达"这条当时已经完成"，不暗示任何交互。 */
                      isTask && done
                        ? this._taskCheckSvg("north-caltab-review-tick", 11)
                        : ""
                    }<span class="north-caltab-review-type">${escapeHtml(
                      r.type || ""
                    )}</span><span class="north-caltab-review-time">${escapeHtml(
                      r.time || ""
                    )}</span><button class="north-caltab-review-open" type="button" data-review-open="${id}" data-tip="打开原文">打开原文</button></span>
                    <span class="north-caltab-review-text" data-review-text>${escapeHtml(
                      content
                    )}</span>
                    <span class="north-caltab-review-actions">
                        <button class="north-caltab-review-toggle" type="button" data-review-toggle="${id}" aria-expanded="${
                          expanded ? "true" : "false"
                        }">${expanded ? "收起" : "展开全文"}</button>
                    </span>
                </span>
            </div>`;
        })
        .join("");
      return `<div class="north-caltab-board-card north-caltab-review">
            ${head}
            ${this._reviewMixHtml(false, false)}
            <div class="north-caltab-review-list">${rows}</div>
        </div>`;
    }

    /* 指标可绑定的记录类型：默认「不限」，候选只列**数据里真实出现过的**类型，
       外加这条指标自己已经存过的那个（最近没记录也还在）。
       不让手打 —— 类型是自由文本，写偏一个字符就静默漏数据。 */
    _metricTypeOptions(current) {
      const names = this._calTabTypeOptions(this._metricRecords()).map((o) => o.name);
      const cur = String(current || "").trim();
      if (cur && names.indexOf(cur) < 0) names.unshift(cur);
      return names.map((name) => ({ value: name, label: name }));
    }

    /* 指标看的那段日期：以锚点为右端、往前 N 天（含右端那天）；
       N = 0 表示「全部」—— 从最早一条记录（不晚于右端）那天算起。
       锚点默认是今天，顶栏的翻页会把它往前挪（见 _bindCalendarTab 里那条分支）。 */
    _metricWindow(records) {
      const anchor =
        this._calTabMetricAnchor instanceof Date ? this._calTabMetricAnchor : new Date();
      const to = this._calKey(anchor);
      const days = parseInt(this._calTabMetricScope, 10);
      if (!Number.isFinite(days) || days <= 0) {
        let from = "";
        (records || []).forEach((r) => {
          const d = r && r.date;
          if (d && d <= to && (!from || d < from)) from = d;
        });
        return { from: from || to, to };
      }
      const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
      d.setDate(d.getDate() - (days - 1));
      return { from: this._calKey(d), to };
    }

    /* 指标段位标题里那段日期。写法与习惯视图的「范围」一致（`9月1日 ~ 11月30日`），
       只有跨年时两头才补上年份 —— 否则「12月31日 ~ 1月5日」读不出是哪一年。 */
    _metricRangeLabel(from, to) {
      const p = (k) => {
        const m = String(k || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
      };
      const a = p(from);
      const b = p(to);
      if (!a || !b) return String(from || "");
      if (a.y !== b.y) {
        return `${a.y}年${a.m}月${a.d}日 ~ ${b.y}年${b.m}月${b.d}日`;
      }
      if (a.m === b.m && a.d === b.d) return `${a.m}月${a.d}日`;
      return `${a.m}月${a.d}日 ~ ${b.m}月${b.d}日`;
    }

    /* 工作台里「过去一年」那一段：以**记录统计那套周期的锚点**为右端（含右端那天）。
       合并前工作台有自己的锚点（_calTabBoardAnchor），现在并成同一个 ——
       一屏只该有一个周期，否则顶栏按了翻页会有区块没跟着动。
       热力图 / 打卡点阵 / 指标走势三块都吃这一份窗口，所以三块永远对得上。 */
    _boardWindow() {
      const anchor =
        this._calTabStatsAnchor instanceof Date
          ? this._calTabStatsAnchor
          : new Date();
      const to = this._calKey(anchor);
      const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
      d.setDate(d.getDate() - (BOARD_SPAN_DAYS - 1));
      return { from: this._calKey(d), to, days: BOARD_SPAN_DAYS };
    }

    /* 工作台那张「过去一年」的右端（Date）。两张「类型」卡在锚点没定过时
       就锚在它上面，所以顶栏翻页时两张卡跟着一起挪。 */
    _boardWindowEndDate() {
      const w = this._boardWindow();
      return new Date(`${w.to}T00:00:00`);
    }

    /* 工作台各张卡自己的周期与锚点，字段名按 scope 拼：
       scope = "dur"  → _calTabBoardDurPeriod / _calTabBoardDurAnchor（类型时长汇总）；
       scope = "tl"   → _calTabBoardTlPeriod  / _calTabBoardTlAnchor（类型时间轴）。
       （早先还有 scope = "type" 的「各类型条数」，那张卡已按使用者要求移除，
       它那套 *_calTabBoardType* 状态也一并删了 —— 想恢复就把状态、卡片、
       BOARD_TABS 里的 "typeCount" 一起加回来。） */
    _boardCardField(scope) {
      return scope === "dur"
        ? "Dur"
        : scope === "tl"
          ? "Tl"
          : "Type";
    }

    /* 工作台这几张卡各自的窗口：近一年 / 日 / 周 / 月 / 年 ——
       与统计视图「时长统计」那套局部周期同款（卡头那颗 pill + 翻页 + 周期文字
       + 合计），只多一档「近一年」：
         「近一年」= 工作台自己那段滚动的一年（跟着顶栏翻页一起挪），
         也就是这几张卡**默认**看的那一段 —— 默认状态与热力图 / 指标走势对齐，
         想细看某一天 / 某一周就切到下面那四档，切过去是自然周期（与统计视图
         的「日 / 周 / 月 / 年」一字不差）。
       周按设置里的「一周从周几开始」对齐：工作台的热力图 / 打卡点阵 / 时间轴
       都跟着这个设置走，这一张不跟着就会在同一屏里出现两种「周」。
       anchor 为空 = 锚在工作台窗口的右端（默认），不是「今天」——
       所以顶栏翻页时卡片跟着挪；在卡上按过翻页之后才钉住自己那一段。 */
    _boardCardWindow(period, anchor) {
      /* 「近一年」直接复用工作台那段滚动的一年 */
      if (period === "board") {
        const w = this._boardWindow();
        return {
          period,
          from: w.from,
          to: w.to,
          label: this._metricRangeLabel(w.from, w.to),
          board: true,
        };
      }
      const base = anchor instanceof Date ? anchor : this._boardWindowEndDate();
      const a = new Date(base.getFullYear(), base.getMonth(), base.getDate());
      const k = (d) => this._calKey(d);
      const p = ["day", "week", "month", "year"].indexOf(period) >= 0 ? period : "month";
      if (p === "day") {
        return {
          period: p,
          from: k(a),
          to: k(a),
          label: `${a.getFullYear()}年${a.getMonth() + 1}月${a.getDate()}日`,
        };
      }
      if (p === "week") {
        const s = this._calTabWeekStartDate(a);
        const e = new Date(s);
        e.setDate(s.getDate() + 6);
        return {
          period: p,
          from: k(s),
          to: k(e),
          label: `${s.getFullYear()}年${s.getMonth() + 1}月${s.getDate()}日 ~ ${
            e.getMonth() + 1
          }月${e.getDate()}日`,
        };
      }
      if (p === "year") {
        return {
          period: p,
          from: k(new Date(a.getFullYear(), 0, 1)),
          to: k(new Date(a.getFullYear(), 11, 31)),
          label: `${a.getFullYear()}年`,
        };
      }
      return {
        period: p,
        from: k(new Date(a.getFullYear(), a.getMonth(), 1)),
        to: k(new Date(a.getFullYear(), a.getMonth() + 1, 0)),
        label: `${a.getFullYear()}年${a.getMonth() + 1}月`,
      };
    }

    /* 卡上切周期：只换周期，锚点保持原样 ——
       没定过就继续跟着工作台窗口（切周期不是「回到今天」，
       而是「换一种粒度看同一段时间」）。 */
    _boardCardSetPeriod(scope, period) {
      if (["board", "day", "week", "month", "year"].indexOf(period) < 0) return;
      this[`_calTabBoard${this._boardCardField(scope)}Period`] = period;
      /* 时间轴是**单日**的读法：它没有「近一年」这一档，切到别的粒度时
         顺手把它单独钉的那一天清掉，免得卡头写着 10 月、图还是 8 月那天。 */
      if (scope === "tl") this._calTabBoardDay = null;
    }

    /* 把一张卡复位到**它自己的默认周期**（默认值见 BOARD_CARD_PERIOD_DEFAULT）。
       卡片的「今」和顶栏的「今天」都走这里 —— 两处各写各的字面量时，
       漏改一处就会留下"按了今天、卡还停在上个月"这种对不上的状态。 */
    _boardCardReset(scope) {
      const def = BOARD_CARD_PERIOD_DEFAULT[scope];
      if (!def) return;
      const field = this._boardCardField(scope);
      this[`_calTabBoard${field}Period`] = def;
      this[`_calTabBoard${field}Anchor`] = null;
    }

    /* 卡上翻页：按当前周期的步长挪这张卡自己的锚点。
       「近一年」这一档挪的是**页面周期那个锚点**（与顶栏那颗按钮同一个状态），
       其余四档挪卡片自己的锚点。都不越过今天 —— 未来没有数据可看。 */
    _boardCardStep(scope, dir) {
      const field = this._boardCardField(scope);
      const period = this[`_calTabBoard${field}Period`] || "board";
      if (period === "board") {
        const base = new Date(
          this._calTabStatsAnchor instanceof Date
            ? this._calTabStatsAnchor
            : new Date()
        );
        base.setDate(base.getDate() + (dir > 0 ? BOARD_STEP_DAYS : -BOARD_STEP_DAYS));
        const limit = new Date();
        limit.setHours(23, 59, 59, 999);
        if (base.getTime() > limit.getTime()) base.setTime(limit.getTime());
        this._calTabStatsAnchor = base;
        return;
      }
      const raw = this[`_calTabBoard${field}Anchor`];
      const base = raw instanceof Date ? raw : this._boardWindowEndDate();
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
      if (period === "day") d.setDate(d.getDate() + dir);
      else if (period === "week") d.setDate(d.getDate() + 7 * dir);
      else if (period === "year") d.setFullYear(d.getFullYear() + dir);
      else d.setMonth(d.getMonth() + dir);
      const now = new Date();
      const limit = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      if (d.getTime() > limit.getTime()) d.setTime(limit.getTime());
      this[`_calTabBoard${field}Anchor`] = d;
    }

    /* 卡头那行控件：周期 pill + 翻页 + 周期文字 + 合计 ——
       与统计视图「时长统计」的区块头同一套读法（pill 用共用的
       .north-caltab-segments 样式，26px 高、选中白底浮起）。
       opts.pills 决定给哪几档（类型时间轴是单日的读法，只给日 / 周 / 月）；
       opts.extra 是塞在周期文字后面的附加控件（时间轴那枚「回到今天」）。 */
    _boardCardHead(scope, title, period, label, total, opts) {
      const o = opts || {};
      const names = { board: "近一年", day: "日", week: "周", month: "月", year: "年" };
      const prevTips = {
        board: "往前 30 天",
        day: "前一天",
        week: "上一周",
        month: "上个月",
        year: "上一年",
      };
      const nextTips = {
        board: "往后 30 天",
        day: "后一天",
        week: "下一周",
        month: "下个月",
        year: "下一年",
      };
      const all = ["board", "day", "week", "month", "year"];
      const pills = (Array.isArray(o.pills) ? o.pills : all).filter(
        (p) => all.indexOf(p) >= 0
      );
      const cur = pills.indexOf(period) >= 0 ? period : pills[0];
      return `<div class="north-caltab-board-cardhead north-caltab-board-cardhead-ctl">
            <span class="north-caltab-board-cardtitle">${escapeHtml(title)}</span>
            <div class="north-caltab-board-headctl">
                <div class="north-caltab-segments north-caltab-board-periods">
                    ${pills
                      .map(
                        (p) =>
                          `<button class="${
                            cur === p ? "active" : ""
                          }" type="button" data-bcard-period="${scope}:${p}" data-tip="${
                            p === "board" ? "工作台那段滚动的一年" : `按${names[p]}看`
                          }">${names[p]}</button>`
                      )
                      .join("")}
                </div>
                <div class="north-caltab-board-nav">
                    <button class="north-caltab-board-navbtn" type="button" data-bcard-nav="${scope}:prev" data-tip="${
        prevTips[cur]
      }"><svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#iconLeft"></use></svg></button>
                    <span class="north-caltab-board-navlabel">${escapeHtml(
                      label
                    )}</span>
                    <button class="north-caltab-board-navbtn" type="button" data-bcard-nav="${scope}:next" data-tip="${
        nextTips[cur]
      }"><svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#iconRight"></use></svg></button>
                </div>
                ${o.extra || ""}
                ${total ? `<span class="north-caltab-board-total">${total}</span>` : ""}
            </div>
        </div>`;
    }

    /* 分桶键：日 = 日期；周 = 所在周的起始日（跟着设置里的「一周从周几开始」）；
       月 = YYYY-MM。 */
    _metricBucketKey(dateKey, scale) {
      const key = String(dateKey || "");
      const m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return key;
      if (scale === "month") return `${m[1]}-${m[2]}`;
      if (scale === "week") {
        const d = new Date(+m[1], +m[2] - 1, +m[3]);
        const ws = this._calWeekStart();
        d.setDate(d.getDate() - ((d.getDay() - ws + 7) % 7));
        return this._calKey(d);
      }
      return key;
    }

    /* 桶的短标签：月 = 「9 月」；周 = 「9/22 起」；日 = 「9/22」 */
    _metricBucketLabel(bucketKey, scale) {
      const m = String(bucketKey).match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
      if (!m) return String(bucketKey);
      if (scale === "month") return `${Number(m[2])} 月`;
      return scale === "week"
        ? `${Number(m[2])}/${Number(m[3])} 起`
        : `${Number(m[2])}/${Number(m[3])}`;
    }

    /* 窗口里**所有**桶键（升序）。只给「默认值」用：有记录的天照常出点，
       没记录的那天也得有个点，折线才不会断成一截一截。
       日 / 周按天步进（周落在它所在周的起始日，跟着设置里的「一周从周几开始」），
       月按月步进。**铺出来的桶最多 4000 个**再兜一道 —— 「全部」窗口 + 日尺度下
       数据攒了十几年时，不能让一张图画上万条竖线、活活卡死渲染。
       （调用方还会把「真有数据的桶」并进来，所以最终横轴可能比 4000 略多几个。） */
    _metricBucketKeysIn(from, to, scale) {
      const out = [];
      const p = (k) => {
        const m = String(k || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
      };
      const a = p(from);
      const b = p(to);
      if (!a || !b || a > b) return out;
      const seen = new Set();
      const push = (d) => {
        const key = this._metricBucketKey(this._calKey(d), scale);
        if (!seen.has(key)) {
          seen.add(key);
          out.push(key);
        }
      };
      if (scale === "month") {
        const cur = new Date(a.getFullYear(), a.getMonth(), 1);
        const end = new Date(b.getFullYear(), b.getMonth(), 1);
        while (cur <= end && out.length < 4000) {
          push(cur);
          cur.setMonth(cur.getMonth() + 1);
        }
        return out;
      }
      const cur = new Date(a);
      if (scale === "week") {
        const ws = this._calWeekStart();
        cur.setDate(cur.getDate() - ((cur.getDay() - ws + 7) % 7));
      }
      const step = scale === "week" ? 7 : 1;
      while (cur <= b && out.length < 4000) {
        push(cur);
        cur.setDate(cur.getDate() + step);
      }
      return out;
    }

    /* 一段文本里的所有数字。四处归一化都是给真实写法准备的：
       全角数字、全角小数点、全角逗号（中文输入法下很容易打出来）、
       千分位逗号（「12,000 步」「１２，０００ 步」都别被拆成两个数）。 */
    _metricNumbers(text) {
      const s = String(text == null ? "" : text)
        .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
        .replace(/[．]/g, ".")
        .replace(/[，]/g, ",")
        .replace(/(\d),(?=\d{3}(?:\D|$))/g, "$1");
      const out = [];
      const re = /-?\d+(?:\.\d+)?/g;
      let m;
      while ((m = re.exec(s))) {
        const v = Number(m[0]);
        if (Number.isFinite(v)) out.push(v);
      }
      return out;
    }

    /* 时长型：统一换算成小时。认「7小时30分」「7 小时」「7.5h」「7:30」「90 分钟」
       这几种手账里常见的写法；都不认就返回 null（调用方会退回普通数字）。 */
    _metricDuration(text) {
      const s = String(text == null ? "" : text).replace(/[０-９]/g, (c) =>
        String.fromCharCode(c.charCodeAt(0) - 0xfee0)
      );
      const hm = s.match(/(\d+(?:\.\d+)?)\s*(?:个?小时|小时|时|h|hr|hours?)/i);
      const mm = s.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分|min)/i);
      if (hm) {
        let v = Number(hm[1]);
        if (mm) v += Number(mm[1]) / 60;
        return Math.round(v * 100) / 100;
      }
      if (mm) return Math.round((Number(mm[1]) / 60) * 100) / 100;
      const clock = s.match(/(?:^|\D)(\d{1,2}):(\d{2})(?!\d)/);
      if (clock) {
        const h = Number(clock[1]);
        const mi = Number(clock[2]);
        if (mi < 60 && h <= 48) return Math.round((h + mi / 60) * 100) / 100;
      }
      return null;
    }

    /* 一组数字按配置的取值方式收敛成一个值 */
    _metricPick(list, how) {
      if (!list || !list.length) return null;
      if (how === "first") return list[0];
      if (how === "max") return Math.max.apply(null, list);
      if (how === "min") return Math.min.apply(null, list);
      if (how === "sum") return list.reduce((a, b) => a + b, 0);
      if (how === "avg") return list.reduce((a, b) => a + b, 0) / list.length;
      return list[list.length - 1];
    }

    /* 一条记录给某个指标贡献的数值；抽不到返回 null。
       返回值里带上命中的分线词（没配分线词、或没命中 → ""），
       「空腹 / 餐后」这类拆线就靠它。 */
    _metricRecordValue(rec, metric) {
      const text = String((rec && rec.content) || "");
      if (!text) return null;
      /* 绑了类型就只认这个类型的记录（类型是「归类」，指标挂在归类上最自然） */
      const wantType = String(metric.type || "").trim();
      if (wantType && String((rec && rec.type) || "").trim() !== wantType) return null;
      const kws = metricKw(metric.match);
      if (kws.length && !kws.some((k) => text.includes(k))) return null;
      const bad = metricKw(metric.exclude);
      if (bad.length && bad.some((k) => text.includes(k))) return null;
      const splitKws = metricKw(metric.split);
      const split = splitKws.find((k) => text.includes(k)) || "";
      /* 先圈出要读的那一段：配了匹配词就取第一个匹配词往后 40 个字
         （在下一个分线词处截断 —— 「空腹血糖 5.6 餐后 7.8」写成一行的记录，
         读空腹那条线时不能把餐后的值也卷进来）。
         那一段里既没有数字也没有时长，才退回整条内容。 */
      let seg = text;
      if (kws.length) {
        let at = -1;
        kws.forEach((k) => {
          const i = text.indexOf(k);
          if (i >= 0 && (at < 0 || i < at)) at = i;
        });
        if (at >= 0) {
          let end = at + 40;
          splitKws.forEach((k) => {
            const i = text.indexOf(k, at + 1);
            if (i >= 0 && i < end) end = i;
          });
          const slice = text.slice(at, end);
          if (this._metricNumbers(slice).length || this._metricDuration(slice) !== null) {
            seg = slice;
          }
        }
      }
      /* 时长还是普通数字：配置写死了就照写死的读；
         auto（默认）看这一段里有没有时长单位 —— 这样「睡眠 7小时30分」和「体重 65.5」
         都不用用户去选一个「数值类型」 */
      const asDuration =
        metric.kind === "duration" ||
        (metric.kind !== "number" &&
          /(?:\d\s*(?:个?小时|小时|时|h|hr|hours?|分钟|分|min))|(?:\d{1,2}:\d{2}(?!\d))/i.test(seg));
      let nums;
      if (asDuration) {
        const h = this._metricDuration(seg);
        nums = h === null ? this._metricNumbers(seg) : [h];
      } else {
        nums = this._metricNumbers(seg);
      }
      if (!nums.length) return null;
      const value = this._metricPick(nums, metric.pick);
      return value === null ? null : { value, split };
    }

    /* 一个指标的数据点：
         keys   —— x 轴的桶键（所有分线的并集、排序后），多条线共用一根轴。
                   配了「默认值」时**铺满整个窗口**（没记录到的桶也在轴上，值是默认值）
         lines  —— [{ key, name, color, points: [{key, label, value, count, isDefault}] }]
         hits   —— 命中并抽到值的条数
         misses —— 命中关键词却没抽到数字的条数（卡片上要提示，见 _metricCardHtml） */
    _metricSeries(records, metric, window) {
      const scale = this._metricScaleOf(metric);
      const splitKws = metricKw(metric.split);
      const kws = metricKw(metric.match);
      const bad = metricKw(metric.exclude);
      /* 类型不符的记录连「未取到数字」都不算 —— 它压根不是这个指标的记录 */
      const wantType = String(metric.type || "").trim();
      const typeOk = (rec) =>
        !wantType || String((rec && rec.type) || "").trim() === wantType;
      const buckets = new Map();
      const allKeys = new Set();
      let hits = 0;
      let misses = 0;
      /* 先按「日期 + 时间」升序排一遍再用。
         记录从 SQL 来的时候是日期倒序的，而「取值 = 最后一条 / 第一条」要的是
         **当天时间上**的最后 / 最前一条 —— 不排的话，同一天里测两次体重会取错那个。
         顺手把区间外的剔掉，后面就不用每条都判一次。 */
      const rows = (records || [])
        .filter(
          (rec) =>
            rec &&
            rec.date &&
            (!window || (rec.date >= window.from && rec.date <= window.to))
        )
        .sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
      rows.forEach((rec) => {
        const got = this._metricRecordValue(rec, metric);
        if (!got) {
          /* 命中关键词却没抽到数字：单独计数。这个功能最容易被当成"插件坏了"
             的就是这种情况，得让用户一眼能自查（卡片脚注会写出来）。 */
          const text = String(rec.content || "");
          const hit =
            typeOk(rec) &&
            (!kws.length || kws.some((k) => text.includes(k))) &&
            !bad.some((k) => text.includes(k));
          if (hit && text.trim()) misses++;
          return;
        }
        hits++;
        const bucketKey = this._metricBucketKey(rec.date, scale);
        allKeys.add(bucketKey);
        const lineKey = got.split || "";
        if (!buckets.has(lineKey)) buckets.set(lineKey, new Map());
        const cells = buckets.get(lineKey);
        if (!cells.has(bucketKey)) {
          cells.set(bucketKey, { n: 0, sum: 0, last: 0, first: 0, max: -Infinity, min: Infinity });
        }
        const cell = cells.get(bucketKey);
        if (cell.n === 0) cell.first = got.value;
        cell.n += 1;
        cell.sum += got.value;
        cell.last = got.value;
        cell.max = Math.max(cell.max, got.value);
        cell.min = Math.min(cell.min, got.value);
      });
      let keys = Array.from(allKeys).sort();
      /* 配了「默认值」就把横轴铺满整个窗口 —— 没记录到的那天也得有一个点
         （值 = 默认值），折线才不会在那天断开。有数据的桶当然一个都不少。 */
      const hasDflt = metric.default !== null && Number.isFinite(metric.default);
      if (hasDflt && window) {
        const full = this._metricBucketKeysIn(window.from, window.to, scale);
        if (full.length) keys = Array.from(new Set(full.concat(keys))).sort();
      }
      /* 按分线词在配置里写的顺序排；没带上分线词的那一组（""）放最后，
         图例读起来就是「空腹 / 餐后 / 未标注」 */
      const lineKeys = Array.from(buckets.keys()).sort((a, b) => {
        if (a === b) return 0;
        if (!a) return 1;
        if (!b) return -1;
        return splitKws.indexOf(a) - splitKws.indexOf(b);
      });
      const colors = this._metricLineColors(metric.color, lineKeys.length);
      const lines = lineKeys.map((lineKey, idx) => ({
        key: lineKey,
        /* 没配分线词时，这条线的名字就是指标名（气泡里显示「体重 · 9/1 · 65.5 kg」）；
           配了分线词、却有些记录没带上分线词的，那些点单独成一条「未标注」线 ——
           不然图例里会出现「血糖 / 空腹 / 餐后」三条，第一条叫什么说不清 */
        name: lineKey || (splitKws.length ? "未标注" : metric.name),
        color: colors[idx],
        points: (hasDflt ? keys.slice() : Array.from(buckets.get(lineKey).keys()).sort())
          .map((bucketKey) => {
            const cell = buckets.get(lineKey).get(bucketKey);
            /* 这个桶里一条都没记录到：配了默认值就补一个默认点
               （count = 0 且打上 isDefault，气泡里会说明这是补出来的）。 */
            if (!cell) {
              return {
                key: bucketKey,
                label: this._metricBucketLabel(bucketKey, scale),
                value: metric.default,
                count: 0,
                isDefault: true,
              };
            }
            /* 桶内留空 = 跟随「取值」（同一个词管两级：一条内容里怎么取、一个桶里怎么并） */
            let value;
            switch (metric.bucket || metric.pick) {
              case "first": value = cell.first; break;
              case "avg": value = cell.sum / cell.n; break;
              case "max": value = cell.max; break;
              case "min": value = cell.min; break;
              case "sum": value = cell.sum; break;
              default: value = cell.last;
            }
            return {
              key: bucketKey,
              label: this._metricBucketLabel(bucketKey, scale),
              value,
              count: cell.n,
            };
          }),
      }));
      return { keys, lines, hits, misses, scale };
    }

    /* 同一指标的多条线（空腹 / 餐后）用色相旋转区分：第一条原色，
       其余前后小幅偏移 —— 一眼看出是一家人，又不会混成一条。 */
    _metricLineColors(base, count) {
      const rgba =
        parseColor(base) || parseColor(DEFAULT_TYPE_COLOR) || { r: 122, g: 173, b: 255, a: 1 };
      const hsv = rgbToHsv(rgba);
      const out = [];
      for (let i = 0; i < Math.max(1, count); i++) {
        if (i === 0) {
          out.push(rgbaToCss({ r: rgba.r, g: rgba.g, b: rgba.b, a: 1 }));
          continue;
        }
        const rgb = hsvToRgb(hsv.h + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 28, hsv.s, hsv.v);
        out.push(rgbaToCss({ r: rgb.r, g: rgb.g, b: rgb.b, a: 1 }));
      }
      return out;
    }

    /* 数值的显示文本（小数位按指标配置，带单位） */
    _metricFmt(value, metric) {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
      const text = Number(value).toFixed(metric.decimals);
      return metric.unit ? `${text} ${metric.unit}` : text;
    }

    /* 一张折线图。坐标空间**按卡片的真实宽度来定**（见 _fitMetricCharts）：
       SVG 里的字号会跟着 viewBox 缩放，坐标空间写死一个值的话，
       卡片宽到 1090px 时字就涨成 24px、窄到 400px 时又缩成 5px（这坑两头都踩过）。
       所以这里接收一个 width，图和字都按它算 —— 缩放比恒为 1:1，字号永远就是 13px 那一档。
       另外三处是给「数值型折线」特意做的：
         1. 纵轴不从 0 起 —— 体重 65 上下的折线从 0 起就是一条直线，这里按数据范围取；
         2. 刻度取整数档（1 / 2 / 5 × 10^k）—— 四等分会算出 65.9 / 65.5 这种读数别扭的
            刻度，手账本那种图都是能一眼读出来的整数；
         3. 左边留出一条刻度带 —— 折线不从 x=0 起笔，第一个点不会压在刻度字上。
       横向参考线有两套，可以同时开：
         · 手填的「目标值」—— 一条虚线 + 「目标 N」标签（指标配置里的 target）；
         · 「最大 / 平均 / 最小」三条 —— 打开 metric.ref 后按**全部数据**算出来画，
           最大在顶、平均在中、最小在底，y 轴范围也会把这三条纳进来，
           免得平均值线跑到图外面去。 */
    _metricChartSvg(series, metric, width) {
      const WIDTH = Math.min(1600, Math.max(320, Math.round(width || 580)));
      /* 高度跟着宽度走但夹在 190~320 之间：太窄了要够高才看得清折线，
         太宽了不必跟着等比拉高（否则一屏只能塞一张卡） */
      const HEIGHT = Math.round(Math.min(320, Math.max(190, WIDTH * 0.34)));
      const PAD_T = 18;
      const PAD_B = 44;
      const PAD_L = 46;
      const PAD_R = 10;
      const plotH = HEIGHT - PAD_T - PAD_B;
      const values = [];
      series.lines.forEach((l) => l.points.forEach((p) => values.push(p.value)));
      if (!values.length) return "";
      let lo = Math.min.apply(null, values);
      let hi = Math.max.apply(null, values);
      const hasTarget = metric.target !== null && Number.isFinite(metric.target);
      if (hasTarget) {
        lo = Math.min(lo, metric.target);
        hi = Math.max(hi, metric.target);
      }
      /* 三条参考线（最大 / 平均 / 最小）：算在**全部线、全部点**上 ——
         不是每条线各来一套，那样「空腹 / 餐后」这种指标会画出六条虚线，看着就糊。
         数值相同的（只有一天数据时最大 = 最小 = 平均）合并成一条，
         免得三条叠在一起、标签互相压。 */
      const dec = Number.isFinite(metric.decimals) ? metric.decimals : 1;
      const refs = [];
      if (metric.ref) {
        const sum = values.reduce((a, b) => a + b, 0);
        [
          { v: Math.max.apply(null, values), label: "最大", below: false, strong: false },
          { v: sum / values.length, label: "平均", below: false, strong: true },
          { v: Math.min.apply(null, values), label: "最小", below: true, strong: false },
        ].forEach((r) => {
          const k = r.v.toFixed(Math.max(0, Math.min(4, dec)));
          if (refs.some((x) => x.v.toFixed(Math.max(0, Math.min(4, dec))) === k)) return;
          refs.push(r);
        });
        refs.forEach((r) => {
          lo = Math.min(lo, r.v);
          hi = Math.max(hi, r.v);
        });
      }
      let span = hi - lo;
      if (span <= 0) span = Math.abs(hi) > 1 ? Math.abs(hi) * 0.2 : 1;
      /* 刻度步长取 1 / 2 / 5 × 10^k，再把上下界对齐到步长的整数倍 */
      const rawStep = (span * 1.24) / 4;
      const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const ratio = rawStep / mag;
      const step = mag * (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10);
      let y0 = Math.floor((lo - span * 0.12) / step) * step;
      let y1 = Math.ceil((hi + span * 0.12) / step) * step;
      if (!Number.isFinite(y0) || !Number.isFinite(y1) || y1 <= y0) {
        y0 = lo - span * 0.12;
        y1 = hi + span * 0.12;
      }
      const yOf = (v) => PAD_T + plotH - ((v - y0) / (y1 - y0)) * plotH;
      const n = series.keys.length;
      /* 桶键 → 下标：**别用 series.keys.indexOf**。配了「默认值」之后横轴会铺满
         整个窗口（「全部」+ 日尺度能到 4000 个桶），indexOf 是线性的、而它每个
         点都要调好几次 —— 4000 个点就是几千万次字符串比较，图会卡住。
         一张表查到底，画多少点都是 O(N)。 */
      const keyIndex = new Map();
      series.keys.forEach((k, i) => keyIndex.set(k, i));
      const xOf = (key) => {
        const i = keyIndex.has(key) ? keyIndex.get(key) : -1;
        return n > 1 && i >= 0
          ? PAD_L + ((WIDTH - PAD_L - PAD_R) * i) / (n - 1)
          : (WIDTH + PAD_L - PAD_R) / 2;
      };
      const baseY = (PAD_T + plotH).toFixed(1);
      let svg = "";
      /* 刻度线：从 y0 到 y1 按步长铺，最多 6 条（步长很小时不至于糊成一片） */
      const ticks = [];
      for (let i = 0; i <= 12; i++) {
        const v = y0 + i * step;
        if (v > y1 + step / 1000) break;
        ticks.push(v);
      }
      if (ticks.length > 6) {
        ticks.length = 0;
        for (let i = 0; i <= 4; i++) ticks.push(y0 + ((y1 - y0) * i) / 4);
      }
      ticks.forEach((v) => {
        const y = yOf(v);
        svg += `<line x1="${PAD_L}" y1="${y.toFixed(1)}" x2="${WIDTH - PAD_R}" y2="${y.toFixed(
          1
        )}" stroke="var(--b3-border-color)" stroke-dasharray="4 5" stroke-width="1" opacity="0.55"/>`;
        svg += `<text x="4" y="${(y + 4).toFixed(
          1
        )}" class="north-caltab-stats-axis-text">${v.toFixed(metric.decimals)}</text>`;
      });
      if (hasTarget) {
        const ty = yOf(metric.target);
        svg += `<line x1="${PAD_L}" y1="${ty.toFixed(1)}" x2="${WIDTH - PAD_R}" y2="${ty.toFixed(
          1
        )}" stroke="var(--b3-theme-on-surface-light)" stroke-width="1" stroke-dasharray="2 3" opacity="0.85"/>`;
        svg += `<text x="${WIDTH - PAD_R}" y="${(ty - 5).toFixed(
          1
        )}" text-anchor="end" class="north-caltab-stats-axis-text">目标 ${metric.target}</text>`;
      }
      /* 三条参考线：最大在最上面、平均在中间、最小在最下面。
         标签默认贴在线上方，最小那条改贴下方（它已经在图底，上方还压着数据点）。
         线一律比刻度线实一点、比数据线虚一点 —— 是「尺子」不是「数据」。 */
      refs.forEach((r) => {
        const y = yOf(r.v);
        svg += `<line x1="${PAD_L}" y1="${y.toFixed(1)}" x2="${WIDTH - PAD_R}" y2="${y.toFixed(
          1
        )}" stroke="var(--b3-theme-on-surface-light)" stroke-width="1" stroke-dasharray="${
          r.strong ? "8 4" : "5 5"
        }" opacity="${r.strong ? 0.8 : 0.5}"/>`;
        svg += `<text x="${WIDTH - PAD_R}" y="${(y + (r.below ? 12 : -5)).toFixed(
          1
        )}" text-anchor="end" class="north-caltab-stats-axis-text">${r.label} ${r.v.toFixed(
          dec
        )}</text>`;
      });
      /* 面积先画、折线后画 —— 反过来的话折线会被自己的半透明面积盖住 */
      series.lines.forEach((line) => {
        if (line.points.length < 2) return;
        const pts = line.points.map((p) => `${xOf(p.key).toFixed(1)},${yOf(p.value).toFixed(1)}`);
        svg += `<path d="M${pts.join(" L")} L${xOf(
          line.points[line.points.length - 1].key
        ).toFixed(1)},${baseY} L${xOf(line.points[0].key).toFixed(1)},${baseY} Z" class="north-caltab-metric-area" style="fill:${line.color}"/>`;
      });
      series.lines.forEach((line) => {
        if (!line.points.length) return;
        const pts = line.points.map((p) => `${xOf(p.key).toFixed(1)},${yOf(p.value).toFixed(1)}`);
        svg += `<path d="M${pts.join(
          " L"
        )}" class="north-caltab-metric-line" style="stroke:${line.color}"/>`;
        line.points.forEach((p) => {
          const cx = xOf(p.key).toFixed(1);
          const cy = yOf(p.value).toFixed(1);
          const tip = escapeHtml(
            `${line.name} · ${p.label} · ${this._metricFmt(p.value, metric)}${
              p.isDefault ? " · 默认值" : p.count > 1 ? ` · ${p.count} 条` : ""
            }`
          );
          svg += `<circle cx="${cx}" cy="${cy}" r="${
            line.points.length > 40 ? 8 : 12
          }" fill="transparent" class="north-caltab-stats-hit" data-tip="${tip}"/>`;
          svg += `<circle cx="${cx}" cy="${cy}" r="4" class="north-caltab-metric-dot" style="stroke:${line.color}"/>`;
        });
      });
      /* x 轴标签：点多了隔几个画一个，首尾一定画；首尾改左右对齐免得被裁掉 */
      const marks = [];
      const stride = n > 10 ? Math.ceil(n / 6) : 1;
      for (let i = 0; i < n; i += stride) marks.push(i);
      if (n && marks[marks.length - 1] !== n - 1) marks.push(n - 1);
      marks.forEach((i) => {
        const x = xOf(series.keys[i]);
        const anchor = i === 0 ? "start" : i === n - 1 ? "end" : "middle";
        svg += `<text x="${x.toFixed(1)}" y="${
          HEIGHT - 16
        }" text-anchor="${anchor}" class="north-caltab-stats-axis-text">${escapeHtml(
          this._metricBucketLabel(series.keys[i], series.scale)
        )}</text>`;
      });
      return `<svg class="north-caltab-metric-chart" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeHtml(
        metric.name
      )}走势图">${svg}</svg>`;
    }

    /* 指标段位的主体：按大类分节，一指标一张卡；还没指标时给一句指路的空态 */
    _buildCalendarMetricHtml() {
      /* 指标数据暂存表：卡片里先留一个空盒子，等整屏插进 DOM、量到真实宽度，
         再由 _fitMetricCharts 取这份数据成图（每次重绘换一份） */
      this._metricRenderCache = new Map();
      const all = this._metrics();
      if (!all.length) return this._metricEmptyHtml();
      /* 顶栏那枚「全部类型」在指标视图里也照常管用：先按选中的类型过一遍记录，
         后面的取数、脚注统计都基于筛过之后的这一份 */
      const picked = this._calTabTypeFilter;
      /* 「任务」开关同样管用：指标是从记录内容里抽数值的，
         只看任务 = 只从任务类型的记录里抽。两个条件是与关系。 */
      const taskOnly =
        !!this._calTabTaskOnly && this._taskTypes().length > 0;
      const records = this._metricRecords().filter((r) => {
        if (!r) return false;
        if (taskOnly && !this._isTaskRecord(r)) return false;
        if (picked && picked.size && !picked.has(String(r.type || "").trim()))
          return false;
        return true;
      });
      const window = this._metricWindow(records);
      const groups = [];
      all.forEach((x) => {
        let g = groups.find((it) => it.name === x.group);
        if (!g) {
          g = { name: x.group, items: [] };
          groups.push(g);
        }
        g.items.push(x.metric);
      });
      const scopeSegs = METRIC_SCOPES.map(
        (o) =>
          `<button class="${
            String(this._calTabMetricScope) === o.value ? "active" : ""
          }" data-caltab-metric-scope="${o.value}">${o.label}</button>`
      ).join("");
      let seq = 0;
      const sections = groups
        .map((g) => {
          const cards = g.items
            .map((m) => this._metricCardHtml(m, records, window, `m${seq++}`))
            .join("");
          return `<div class="north-caltab-metric-group">
              <div class="north-caltab-metric-grouphead">
                <span class="north-caltab-metric-groupname">${escapeHtml(g.name)}</span>
                <span class="north-caltab-metric-groupcount">${g.items.length} 个指标</span>
              </div>
              <div class="north-caltab-metric-cards">${cards}</div>
            </div>`;
        })
        .join("");
      /* 工具行只留「看多长」的段位：日期已经写在标题里（与习惯视图同款），
         「管理指标」入口也不在这里重复 —— 它在「设置 · 指标设置」里，只留一处。 */
      return `<div class="north-caltab-metric">
          <div class="north-caltab-metric-bar">
            <div class="north-caltab-segments north-caltab-metric-scopes">${scopeSegs}</div>
          </div>
          ${sections}
        </div>`;
    }

    /* 单个指标的卡片：卡头（名称 / 最近值 / 变化 / 尺度段位）＋ 图例 ＋ 折线 ＋ 脚注。
       折线先留一个空盒子，等整屏插进 DOM 之后由 _fitMetricCharts 按卡片真实宽度二次成图 ——
       这里不知道卡片会渲染成多宽，写死宽度就会一会儿太大一会儿太小。 */
    _metricCardHtml(metric, records, window, cacheKey) {
      const series = this._metricSeries(records, metric, window);
      const points = series.lines.reduce((n, l) => n + l.points.length, 0);
      const scaleSegs = METRIC_SCALES.map(
        (o) =>
          `<button class="${
            this._metricScaleOf(metric) === o.value ? "active" : ""
          }" data-caltab-metric-scale="${o.value}" data-caltab-metric-name="${escapeHtml(
            metric.name
          )}">${o.label}</button>`
      ).join("");
      /* 最近值取「最后有数据的那条线」的最后一点；变化量取同一条线上一个点的差 */
      let lastPoint = null;
      let lineOfLast = null;
      series.lines.forEach((l) => {
        const p = l.points[l.points.length - 1];
        if (p && (!lastPoint || p.key > lastPoint.key)) {
          lastPoint = p;
          lineOfLast = l;
        }
      });
      let delta = null;
      if (lineOfLast && lastPoint) {
        const idx = lineOfLast.points.indexOf(lastPoint);
        if (idx > 0) delta = lastPoint.value - lineOfLast.points[idx - 1].value;
      }
      /* 周 / 月的「求和」刻度下，最后那一格往往还没走完 —— 拿它跟上一格比出来的差
         会突然很大（这周才过三天 vs 上周满七天），看着像暴跌。未走完的周期不给差值。 */
      if (
        delta !== null &&
        series.scale !== "day" &&
        lastPoint &&
        lastPoint.key === this._metricBucketKey(this._calKey(new Date()), series.scale)
      ) {
        delta = null;
      }
      const legend =
        series.lines.length > 1
          ? `<div class="north-caltab-metric-legend">${series.lines
              .map(
                (l) =>
                  `<span class="north-caltab-metric-legenditem"><i style="background:${
                    l.color
                  }"></i>${escapeHtml(l.name)}</span>`
              )
              .join("")}</div>`
          : "";
      const foot = [`${series.hits} 条记录`];
      if (series.misses > 0) {
        foot.push(`${series.misses} 条命中但没取到数字，可检查内容写法或「匹配词」`);
      }
      /* 交给二次成图：把这一个指标的数据存下，等量出卡片宽度再画 */
      if (cacheKey && points) {
        this._metricRenderCache.set(cacheKey, { metric, series });
      }
      return `<div class="north-caltab-metric-card${points ? "" : " is-empty"}">
          <div class="north-caltab-metric-head">
            <span class="north-caltab-metric-chipdot" style="background:${metric.color}"></span>
            <span class="north-caltab-metric-name">${escapeHtml(metric.name)}</span>
            ${
              metric.type
                ? `<span class="north-caltab-metric-type" data-tip="只统计「${escapeHtml(
                    metric.type
                  )}」类型的记录">${escapeHtml(metric.type)}</span>`
                : ""
            }
            <span class="north-caltab-metric-last">${
              lastPoint
                ? `最近 <b>${Number(lastPoint.value).toFixed(metric.decimals)}</b>${
                    metric.unit ? " " + escapeHtml(metric.unit) : ""
                  }${lastPoint.isDefault ? "（默认值）" : ""}`
                : "暂无数据"
            }</span>
            ${
              delta === null
                ? ""
                : `<span class="north-caltab-metric-delta">${
                    delta >= 0 ? "+" : ""
                  }${delta.toFixed(metric.decimals)}</span>`
            }
            <div class="north-caltab-segments north-caltab-metric-scales">${scaleSegs}</div>
          </div>
          ${legend}
          ${
            points
              ? `<div class="north-caltab-metric-chartbox" data-caltab-metric-chart="${escapeHtml(
                  cacheKey
                )}"></div>`
              : `<div class="north-caltab-metric-none">这段区间里没找到「${escapeHtml(
                  metric.match || metric.name
                )}」的数值</div>`
          }
          <div class="north-caltab-metric-foot">${escapeHtml(foot.join(" · "))}</div>
        </div>`;
    }

    /* 按每张卡的**真实宽度**逐张重画折线。
       为什么必须二次成图：SVG 里的字号跟着 viewBox 缩放，坐标空间写死就必然
       一头太小一头太大（实测：卡片 400px 时字号缩到 5px、1090px 时涨到 24px）。
       这里量出卡片宽度，用同宽的坐标空间重画，缩放比就是 1:1。
       顺带挂一个 ResizeObserver：标签页在后台创建时量不到宽度（clientWidth 为 0），
       等它可见、或用户拖宽窗口之后再补一次 —— 与月视图对齐那套是同一个路子。 */
    _fitMetricCharts(container) {
      if (!container || !this._metricRenderCache) return;
      const boxes = container.querySelectorAll("[data-caltab-metric-chart]");
      boxes.forEach((box) => {
        const hit = this._metricRenderCache.get(
          box.getAttribute("data-caltab-metric-chart") || ""
        );
        if (!hit) return;
        const draw = () => {
          const w = Math.round(box.clientWidth || 0);
          /* 量不到宽度（后台标签页）时按默认宽度先画一版，别留空 */
          const width = w > 0 ? w : 580;
          if (box._metricW === width && box.firstChild) return;
          box._metricW = width;
          box.innerHTML = this._metricChartSvg(hit.series, hit.metric, width);
        };
        draw();
        if (typeof ResizeObserver === "function" && box._metricRO !== true) {
          box._metricRO = true;
          const ro = new ResizeObserver(() => {
            if (!box.isConnected) {
              ro.disconnect();
              return;
            }
            draw();
          });
          ro.observe(box);
        }
      });
    }

    /* 还没有指标时的空态：与习惯视图的空态同一个样子 ——
       一句说明 + 一枚「去设置」，点了直接落到「设置 · 指标设置」。
       这里不摆任何操作项：建、改都在「设置 · 指标设置」里做。 */
    _metricEmptyHtml() {
      return `<div class="north-caltab-metric north-caltab-metric--empty">
          <div class="north-caltab-metric-empty">
            <div class="north-caltab-metric-empty-title">还没有指标</div>
            <div class="north-caltab-metric-empty-desc">去「设置 → 指标设置」里建一个：填一个内容里会出现的词，就围绕它生成一个指标。</div>
            <button class="north-caltab-metric-empty-btn" type="button" data-caltab-act="settings" data-settings-group="metric">去设置</button>
          </div>
        </div>`;
    }

    /* 指标改动的落盘：输入框里每敲一下都写盘太吵，攒 400ms 一起写
       （同 _typesDirty 那套；关窗与卸载时会各补一次） */
    _saveMetrics() {
      this._metricsDirty = true;
      clearTimeout(this._metricsTimer);
      this._metricsTimer = setTimeout(() => this._flushMetrics(), 400);
    }

    _flushMetrics() {
      if (this._metricsTimer) {
        clearTimeout(this._metricsTimer);
        this._metricsTimer = null;
      }
      if (!this._metricsDirty) return;
      this._metricsDirty = false;
      this._persist("保存指标");
    }

    /* 打开「指标管理」弹窗（复用类型管理那套 .tt-modal 骨架：拖拽、ESC、点遮罩关闭） */
    _openMetricManagerModal(onClose) {
      if (this._metricModal) {
        this._metricModal.remove();
        this._metricModal = null;
      }
      const modal = document.createElement("div");
      modal.className = "tt-modal";
      modal.innerHTML = `
        <div class="tt-modal__backdrop"></div>
        <div class="tt-modal__panel">
          <div class="tt-modal__header">
            <span class="tt-modal__header-title">指标管理</span>
            <button class="tt-modal__close" type="button" aria-label="关闭">×</button>
          </div>
          <div class="tt-modal__body"></div>
        </div>
      `;
      modal.querySelector(".tt-modal__body").appendChild(this._buildMetricSettings());

      const panel = modal.querySelector(".tt-modal__panel");
      const header = modal.querySelector(".tt-modal__header");
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let baseLeft = 0;
      let baseTop = 0;

      const ensurePositioned = () => {
        if (panel.style.position === "fixed") return;
        const r = panel.getBoundingClientRect();
        panel.style.position = "fixed";
        panel.style.margin = "0";
        panel.style.left = r.left + "px";
        panel.style.top = r.top + "px";
      };
      const onMove = (e) => {
        if (!dragging) return;
        let nx = baseLeft + (e.clientX - startX);
        let ny = baseTop + (e.clientY - startY);
        nx = Math.max(8, Math.min(nx, window.innerWidth - panel.offsetWidth - 8));
        ny = Math.max(8, Math.min(ny, window.innerHeight - panel.offsetHeight - 8));
        panel.style.left = nx + "px";
        panel.style.top = ny + "px";
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        header.classList.remove("tt-modal__header--dragging");
        document.body.style.userSelect = "";
      };
      header.addEventListener("mousedown", (e) => {
        if (e.target.closest(".tt-modal__close")) return;
        ensurePositioned();
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        baseLeft = panel.getBoundingClientRect().left;
        baseTop = panel.getBoundingClientRect().top;
        header.classList.add("tt-modal__header--dragging");
        document.body.style.userSelect = "none";
        e.preventDefault();
      });
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      const onKey = (e) => {
        if (e.key === "Escape") close();
      };
      const close = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.removeEventListener("keydown", onKey, true);
        /* 取色面板挂在 body 上，不随弹窗销毁，得手动收掉 */
        if (typeof this._closeColorPicker === "function") this._closeColorPicker();
        modal.remove();
        if (this._metricModal === modal) this._metricModal = null;
        /* 关窗前把攒着的改动落盘，再通知调用方重绘指标段位 */
        this._flushMetrics();
        if (typeof onClose === "function") {
          try {
            onClose();
          } catch (e) {
            console.warn(`${NAME}：指标管理关闭回调失败`, e);
          }
        }
      };
      document.addEventListener("keydown", onKey, true);
      modal.querySelector(".tt-modal__backdrop").addEventListener("click", close);
      modal.querySelector(".tt-modal__close").addEventListener("click", close);
      document.body.appendChild(modal);
      ensurePositioned();
      this._metricModal = modal;
    }

    /* 回顾规则的单项设置弹窗。
       设置页三行各管一项，点哪一行只开哪一项 —— 把三项塞进同一个弹窗时，
       只想改条数也得先看完周期和范围，反而找不到重点。
       弹窗只有两块：**常用**（预设芯片）与**自定义**（数字步进器）。
       以前顶上还挂一张"推荐"卡，多数人点一下就走 —— 现在推荐值就是默认值，
       那张卡没有存在意义了，去掉；自定义区反过来常驻，
       以前要先点「自定义」芯片才露出输入框，想填 12 条得点两下，
       现在数字框一直在那儿，芯片只管"常用值"。
       改动即时生效、不用再点保存。
       弹窗复用 .tt-modal 骨架（拖拽 / ESC / 点遮罩关闭）。 */
    _openReviewSettingsModal(kind) {
      const KINDS = {
        count: {
          title: "每次条数",
          summary: () => `${this._reviewCount()} 条`,
          presets: REVIEW_COUNT_OPTIONS,
          min: REVIEW_COUNT_MIN,
          max: REVIEW_COUNT_MAX,
          step: 1,
          unit: "条",
          hint: () => `每次挑 ${REVIEW_COUNT_MIN} ~ ${REVIEW_COUNT_MAX} 条`,
          /* 数字框里显示什么：条数本身就是那个数 */
          number: () => this._reviewCount(),
          numberFor: (v) => Number(v),
          /* 当前状态是不是这个预设（自定义值恰好等于预设时也算） */
          isPreset: (v) => String(this._reviewCount()) === v,
          pick: (v) => {
            this.data.reviewCount = normReviewCount(v);
          },
          apply: (n) => {
            this.data.reviewCount = normReviewCount(n);
          },
        },
        cadence: {
          title: "回顾周期",
          summary: () => this._reviewCadenceLabel(),
          presets: REVIEW_CADENCE_OPTIONS.filter((o) => o.value !== "custom"),
          min: 1,
          max: 365,
          step: 1,
          unit: "天",
          hint: () => "每 1 ~ 365 天换一批",
          /* 预设档位折算成天数：点「每周」，框里就是 7；
             用户改成 14，就落到「每 14 天」这个自定义档。 */
          number: () => {
            const c = this._reviewCadence();
            return c === "custom"
              ? this._reviewCadenceDays()
              : REVIEW_CADENCE_DAYS[c] || REVIEW_CADENCE_DAYS.week;
          },
          numberFor: (v) => REVIEW_CADENCE_DAYS[v] || this._reviewCadenceDays(),
          isPreset: (v) => this._reviewCadence() === v,
          pick: (v) => {
            this.data.reviewCadence = normReviewCadence(v);
          },
          apply: (n) => {
            const days = normReviewCadenceDays(n);
            /* 手填的天数正好等于某个预设档，就落到那个档上：
               填 7 应该是「每周」而不是「每 7 天」—— 两者周期一样，
               但前者跟工作台显示的批次口径完全一致。 */
            const hit = Object.keys(REVIEW_CADENCE_DAYS).find(
              (k) => REVIEW_CADENCE_DAYS[k] === days
            );
            if (hit) {
              this.data.reviewCadence = hit;
            } else {
              this.data.reviewCadence = "custom";
              this.data.reviewCadenceDays = days;
            }
          },
        },
        scope: {
          title: "回顾范围",
          summary: () => this._reviewScopeLabel(),
          presets: REVIEW_SCOPE_OPTIONS.filter((o) => o.value !== "custom"),
          min: 1,
          max: 36500,
          step: 30,
          unit: "天",
          hint: () =>
            this._reviewScope() === "all"
              ? "「全部」= 不限天数；改成数字就只看近 N 天"
              : "近 1 ~ 36500 天",
          number: () => {
            const s = this._reviewScope();
            return s === "custom"
              ? this._reviewScopeDays()
              : REVIEW_SCOPE_DAYS[s] || this._reviewScopeDays();
          },
          numberFor: (v) => REVIEW_SCOPE_DAYS[v] || this._reviewScopeDays(),
          isPreset: (v) => this._reviewScope() === v,
          pick: (v) => {
            this.data.reviewScope = normReviewScope(v);
          },
          apply: (n) => {
            const days = normReviewScopeDays(n);
            /* 同理：填 365 落到「近一年」，填 1095 落到「近三年」 */
            const hit = Object.keys(REVIEW_SCOPE_DAYS).find(
              (k) => REVIEW_SCOPE_DAYS[k] === days
            );
            if (hit) {
              this.data.reviewScope = hit;
            } else {
              this.data.reviewScope = "custom";
              this.data.reviewScopeDays = days;
            }
          },
        },
      };
      const cfg = KINDS[kind] || KINDS.count;
      kind = KINDS[kind] ? kind : "count";
      if (this._reviewSettingsModal) {
        /* 有 close 就交给它收（连监听一起摘）；没有才退回裸移除 */
        if (this._reviewSettingsClose) {
          this._reviewSettingsClose(true);
        } else {
          this._reviewSettingsModal.remove();
          this._reviewSettingsModal = null;
        }
      }
      const modal = document.createElement("div");
      modal.className = "tt-modal";
      modal.innerHTML = `
        <div class="tt-modal__backdrop"></div>
        <div class="tt-modal__panel north-rvs north-rvs--single">
          <div class="tt-modal__header">
            <span class="tt-modal__header-title">${escapeHtml(cfg.title)}</span>
            <button class="tt-modal__close" type="button" aria-label="关闭">×</button>
          </div>
          <div class="tt-modal__body">
            <div class="north-rvs-current">当前 <b class="north-rvs-current-val"></b></div>
            <div class="north-rvs-sec">
              <div class="north-rvs-sec-title">常用</div>
              <div class="north-rvs-chips"></div>
            </div>
            <div class="north-rvs-sec">
              <div class="north-rvs-sec-title">自定义</div>
              <div class="north-rvs-custom">
                <button class="north-rvs-step" type="button" data-rvs-step="-1" aria-label="减少">−</button>
                <input class="north-rvs-input" type="number" inputmode="numeric" />
                <button class="north-rvs-step" type="button" data-rvs-step="1" aria-label="增加">+</button>
                <span class="north-rvs-unit"></span>
                <button class="north-rvs-apply" type="button">确定</button>
              </div>
              <div class="north-rvs-hint"></div>
            </div>
          </div>
        </div>
      `;
      const panel = modal.querySelector(".tt-modal__panel");
      const header = modal.querySelector(".tt-modal__header");

      const currentEl = modal.querySelector(".north-rvs-current-val");
      const chipsEl = modal.querySelector(".north-rvs-chips");
      const input = modal.querySelector(".north-rvs-input");
      const hintEl = modal.querySelector(".north-rvs-hint");
      modal.querySelector(".north-rvs-unit").textContent = cfg.unit;
      input.min = String(cfg.min);
      input.max = String(cfg.max);
      input.step = "1";

      /* 预设芯片：常用值点一下就切过去，数字框跟着显示对应的天数 */
      chipsEl.innerHTML = cfg.presets
        .map(
          (o) =>
            `<button class="north-rvs-chip" type="button" data-rvs-value="${escapeHtml(
              o.value
            )}">${escapeHtml(o.label)}</button>`
        )
        .join("");

      /* 刷新弹窗里的显示：当前值 + 芯片选中态 + 提示。
         只改显示，不动输入框 —— 用户正在打字时别把他的光标冲掉。 */
      const sync = () => {
        currentEl.textContent = cfg.summary();
        hintEl.textContent = cfg.hint();
        chipsEl.querySelectorAll("[data-rvs-value]").forEach((el) => {
          el.classList.toggle("is-active", cfg.isPreset(el.dataset.rvsValue));
        });
      };

      /* 已落盘的那个数字：用来判断"这次提交到底有没有变"。
         不变就不重写盘、不重绘（改一次设置重排一次回顾页不值当）。 */
      let saved = cfg.number();
      input.value = String(saved);

      const commit = (n) => {
        const raw = Number(n);
        if (!Number.isFinite(raw)) {
          input.value = String(saved);
          return;
        }
        const next = Math.min(cfg.max, Math.max(cfg.min, Math.round(raw)));
        if (next === saved) {
          input.value = String(next);
          sync();
          return;
        }
        cfg.apply(next);
        saved = cfg.number();
        input.value = String(saved);
        this._persist("保存回顾规则");
        sync();
        this._syncReviewSettingsRows();
        this._refreshCalendarTabs();
        this._refreshDockReview();
      };

      const afterChange = () => {
        sync();
        this._syncReviewSettingsRows();
        this._refreshCalendarTabs();
        this._refreshDockReview();
      };

      /* 芯片点击：单选。点完立刻生效，数字框同步显示这一档对应的数字。 */
      chipsEl.addEventListener("click", (e) => {
        const chip = e.target.closest("[data-rvs-value]");
        if (!chip) return;
        const value = chip.dataset.rvsValue;
        cfg.pick(value);
        saved = cfg.number();
        input.value = String(cfg.numberFor(value));
        this._persist("保存回顾规则");
        afterChange();
      });

      /* 步进按钮：− / ＋，点一下就加减一档并立刻生效。
         范围项的步长是 30 天（一格一个月），条数与周期是 1。 */
      modal.querySelectorAll("[data-rvs-step]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const delta = Number(btn.dataset.rvsStep) * cfg.step;
          commit(Number(input.value) + delta);
        });
      });

      /* 数字框：输入过程中只改框里的字，提交（确定 / 回车 / 失焦）才落盘。
         不按一下确定就生效 —— 一路敲"12"的时候中间那几个数不该被存进去。 */
      input.addEventListener("change", () => commit(input.value));
      input.addEventListener("blur", () => commit(input.value));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit(input.value);
          input.blur();
        }
      });

      /* 「确定」：给一个明明白白的落点，别逼用户猜"改完要不要点哪儿"。 */
      modal.querySelector(".north-rvs-apply").addEventListener("click", () => {
        commit(input.value);
      });

      sync();

      /* —— 弹窗交互：拖拽 / ESC / 点遮罩关闭（与指标管理同一套） —— */
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let baseLeft = 0;
      let baseTop = 0;
      const ensurePositioned = () => {
        if (panel.style.position === "fixed") return;
        const r = panel.getBoundingClientRect();
        panel.style.position = "fixed";
        panel.style.margin = "0";
        panel.style.left = r.left + "px";
        panel.style.top = r.top + "px";
      };
      const onMove = (e) => {
        if (!dragging) return;
        let nx = baseLeft + (e.clientX - startX);
        let ny = baseTop + (e.clientY - startY);
        nx = Math.max(8, Math.min(nx, window.innerWidth - panel.offsetWidth - 8));
        ny = Math.max(8, Math.min(ny, window.innerHeight - panel.offsetHeight - 8));
        panel.style.left = nx + "px";
        panel.style.top = ny + "px";
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        header.classList.remove("tt-modal__header--dragging");
        document.body.style.userSelect = "";
      };
      header.addEventListener("mousedown", (e) => {
        if (e.target.closest(".tt-modal__close")) return;
        ensurePositioned();
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        baseLeft = panel.getBoundingClientRect().left;
        baseTop = panel.getBoundingClientRect().top;
        header.classList.add("tt-modal__header--dragging");
        document.body.style.userSelect = "none";
        e.preventDefault();
      });
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      const onKey = (e) => {
        if (e.key === "Escape") close();
      };
      /* silent = true 表示"不是用户点的关闭"（切到另一项 / 插件卸载）：
         这时不重绘页面，只负责摘监听。切项时下一层马上会自己画，
         再刷一遍日历会白白多一次重排。 */
      const close = (silent) => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.removeEventListener("keydown", onKey, true);
        modal.remove();
        if (this._reviewSettingsModal === modal) this._reviewSettingsModal = null;
        if (this._reviewSettingsClose === close) this._reviewSettingsClose = null;
        if (silent === true) return;
        /* 设置弹窗里的三行是静态文案，关掉这层后同步一次当前值 */
        this._syncReviewSettingsRows();
        this._refreshCalendarTabs();
        this._refreshDockReview();
      };
      document.addEventListener("keydown", onKey, true);
      modal.querySelector(".tt-modal__backdrop").addEventListener("click", close);
      modal.querySelector(".tt-modal__close").addEventListener("click", close);

      document.body.appendChild(modal);
      ensurePositioned();
      this._reviewSettingsModal = modal;
      this._reviewSettingsClose = close;
    }

    /* 指标管理面板：大类（一个盒子）＋ 盒子里若干指标卡片。
       极简优先 —— 一张卡默认只露两样：**匹配词**（唯一必填，填一个词就能用）和
       「更多」开关（名称、单位、目标值、小数位、分线词、排除词、取值、桶内、尺度都在里面）。
       已经设过高级项的老配置会自动展开那一张卡，免得用户以为设置丢了。
       数值类型不再让人选：解析时自动判断（内容里带「小时 / 分钟」这类时长单位就按时长读）。 */
    _buildMetricSettings() {
      const wrap = document.createElement("div");
      wrap.className = "tt-metrics";
      wrap.innerHTML = `
        <div class="tt-metrics__intro">填一个内容里会出现的词，就围绕它生成一个指标。其余设置收在「更多」里，按需展开 —— 里面另有「默认值」（没记录到的那天用它补点，折线不断）与「参考线」（画出最大 / 平均 / 最小三条横线）。</div>
        <div class="tt-metrics__groups"></div>
        <button class="tt-metrics__group-add" type="button"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconAdd"></use></svg> 添加大类</button>
        <div class="tt-metrics__hint">改动即时保存；关掉这个窗口后指标段位会刷新。</div>
      `;
      const groupsEl = wrap.querySelector(".tt-metrics__groups");

      const segRow = (label, options, current, onPick) => {
        const row = document.createElement("div");
        row.className = "tt-metrics__field";
        row.innerHTML = `<span class="tt-metrics__label">${label}</span><span class="tt-metrics__seg"></span>`;
        const seg = row.querySelector(".tt-metrics__seg");
        options.forEach((o) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "tt-metrics__segbtn" + (o.value === current ? " on" : "");
          btn.textContent = o.label;
          btn.addEventListener("click", () => {
            seg
              .querySelectorAll(".tt-metrics__segbtn")
              .forEach((b) => b.classList.remove("on"));
            btn.classList.add("on");
            onPick(o.value);
          });
          seg.appendChild(btn);
        });
        return row;
      };

      const metricEl = (metric, gi, mi) => {
        /* 卡片上拿到的是**原始**配置对象，字段可能压根没写过（新建的指标只有 match）。
           所以显示值与「算不算高级项」都先过一遍归一化，免得出现空高亮、
           或者 小数位 显示成 undefined。改的仍是原对象。 */
        const nm = normMetric(metric);
        const el = document.createElement("div");
        el.className = "tt-metrics__item";
        el.innerHTML = `
          <div class="tt-metrics__item-head">
            <button type="button" class="tt-metrics__item-color" title="指标颜色"></button>
            <input type="text" class="tt-metrics__item-kw" data-f="match" placeholder="匹配词：内容里出现的词" />
            <button type="button" class="tt-metrics__item-more">更多</button>
            <button class="tt-metrics__item-remove" type="button" title="删除该指标"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconMin"></use></svg></button>
          </div>
          <div class="tt-metrics__item-extra" hidden>
            <div class="tt-metrics__item-row">
              <input type="text" class="tt-metrics__item-name" placeholder="名称（留空跟随匹配词）" maxlength="12" />
              <input type="text" class="tt-metrics__item-unit" placeholder="单位" maxlength="8" />
              <input type="text" class="tt-metrics__item-target" placeholder="目标值" />
              <label class="tt-metrics__decimals"><span>小数位</span><input type="number" class="tt-metrics__item-dec" min="0" max="4" step="1" /></label>
            </div>
            <div class="tt-metrics__item-row">
              <input type="text" class="tt-metrics__item-split" placeholder="分线词：按它拆成多条线" />
              <input type="text" class="tt-metrics__item-exclude" placeholder="排除词：出现就跳过" />
            </div>
            <div class="tt-metrics__item-row">
              <input type="text" class="tt-metrics__item-default" placeholder="默认值：没记录到的那天用它补（留空 = 不补）" />
            </div>
            <div class="tt-metrics__item-segs"></div>
          </div>
        `;
        const colorBtn = el.querySelector(".tt-metrics__item-color");
        const matchInput = el.querySelector('[data-f="match"]');
        const moreBtn = el.querySelector(".tt-metrics__item-more");
        const extra = el.querySelector(".tt-metrics__item-extra");
        const nameInput = el.querySelector(".tt-metrics__item-name");
        const unitInput = el.querySelector(".tt-metrics__item-unit");
        const targetInput = el.querySelector(".tt-metrics__item-target");
        const decInput = el.querySelector(".tt-metrics__item-dec");
        const splitInput = el.querySelector(".tt-metrics__item-split");
        const excludeInput = el.querySelector(".tt-metrics__item-exclude");
        const dfltInput = el.querySelector(".tt-metrics__item-default");
        const removeBtn = el.querySelector(".tt-metrics__item-remove");

        /* 绑了类型时这个色块只是「显示」类型色：点了也不该能改 ——
           改了不会生效，让人白忙一场。要换颜色请去「设置 · 类型管理」改类型色。 */
        const picker = this._initColorPicker(colorBtn, {
          color: this._metricColorOf(metric),
          onChange: (hex) => {
            metric.color = hex;
            this._saveMetrics();
          },
          canOpen: () => {
            /* 判据跟色块的「跟随态」一致：**颜色确实由类型决定**才拦。
               绑的类型在类型表里查不到色（没配过 / 被删了）时，颜色还是指标自己的，
               那就照旧让人改 —— 否则会出现「显示的是我的色、却点不动」的怪事。 */
            const typeColor = this._typeColorOf(metric.type);
            if (!typeColor) return true;
            showMessage(`${NAME}：颜色跟随类型「${String(metric.type).trim()}」，改颜色请到「设置 · 类型管理」`);
            return false;
          },
        });
        /* 色块跟着类型一起换：留空时画自己的色、可点；绑了类型就画类型色、去掉可点的样子 */
        const syncMetricColor = () => {
          const typeColor = this._typeColorOf(metric.type);
          colorBtn.classList.toggle("is-follow", !!typeColor);
          picker.setColor(typeColor || metric.color || DEFAULT_TYPE_COLOR);
          colorBtn.title = typeColor
            ? `跟随类型「${String(metric.type).trim()}」的颜色`
            : "指标颜色";
        };
        /* 类型（可选）：**先选类型，再在这个类型的内容里找匹配词** ——
           与记录结构「时间 类型：内容」对齐。不选就是「不限类型」，
           行为与加类型之前完全一致（老配置没有这个字段，一并走这条）。 */
        const typeCddl = this._buildCddl({
          options: [{ value: "", label: "不限类型" }].concat(this._metricTypeOptions(nm.type)),
          value: nm.type,
          placeholder: "不限类型",
          onChange: (v) => {
            metric.type = v;
            this._saveMetrics();
            /* 一选完就换色 —— 不然要关窗重开才看得到 */
            syncMetricColor();
          },
        });
        typeCddl.classList.add("tt-metrics__item-type");
        matchInput.parentNode.insertBefore(typeCddl, matchInput);
        syncMetricColor();

        /* 让「新建后聚焦到匹配词」找得到这个输入框 */
        matchInput._metric = metric;
        matchInput.value = nm.match;
        nameInput.value = nm.name;
        unitInput.value = nm.unit;
        targetInput.value = nm.target === null ? "" : String(nm.target);
        decInput.value = String(nm.decimals);
        splitInput.value = nm.split;
        excludeInput.value = nm.exclude;
        dfltInput.value = nm.default === null ? "" : String(nm.default);

        /* 设过高级项的（排除词 / 分线词 / 目标 / 默认值 / 参考线 / 小数位 / 尺度 / 桶内）
           默认展开，否则用户打开管理窗口会以为自己的配置丢了 */
        const advanced =
          !!nm.exclude ||
          !!nm.split ||
          nm.target !== null ||
          nm.default !== null ||
          !!nm.ref ||
          nm.decimals !== 1 ||
          nm.scale !== "day" ||
          !!nm.bucket;
        if (advanced) extra.hidden = false;
        moreBtn.classList.toggle("on", advanced);
        moreBtn.addEventListener("click", () => {
          extra.hidden = !extra.hidden;
          moreBtn.classList.toggle("on", !extra.hidden);
        });

        /* 字段都直接改属性对象（就是 data.metricGroups 里的那个），攒 400ms 一起落盘 */
        const bind = (input, key, read) => {
          input.addEventListener("input", () => {
            metric[key] = read ? read(input) : input.value.trim();
            this._saveMetrics();
          });
        };
        bind(matchInput, "match");
        bind(nameInput, "name");
        bind(unitInput, "unit");
        bind(splitInput, "split");
        bind(excludeInput, "exclude");
        bind(targetInput, "target");
        /* 默认值：留空 / 非数字 → null（= 不补点），与 normMetric 同一套判据 */
        bind(dfltInput, "default", (inp) => {
          const raw = String(inp.value == null ? "" : inp.value).trim();
          if (raw === "") return null;
          const v = Number(raw);
          return Number.isFinite(v) ? v : null;
        });
        bind(decInput, "decimals", (inp) => {
          const n = Math.round(Number(inp.value));
          return Number.isFinite(n) ? Math.max(0, Math.min(4, n)) : 1;
        });
        removeBtn.addEventListener("click", () => {
          this.data.metricGroups[gi].items.splice(mi, 1);
          this._saveMetrics();
          render();
        });

        const segs = el.querySelector(".tt-metrics__item-segs");
        segs.appendChild(
          segRow("取值", METRIC_PICKS, nm.pick, (v) => {
            metric.pick = v;
            this._saveMetrics();
          })
        );
        segs.appendChild(
          segRow(
            "桶内",
            [{ value: "", label: "跟随取值" }].concat(METRIC_BUCKETS),
            nm.bucket,
            (v) => {
              metric.bucket = v;
              this._saveMetrics();
            }
          )
        );
        segs.appendChild(
          segRow("尺度", METRIC_SCALES, nm.scale, (v) => {
            metric.scale = v;
            this._saveMetrics();
          })
        );
        /* 参考线：打开后在折线图上按全部数据画三条横向虚线
           （最大在顶、平均在中、最小在底）。与手填的「目标值」线并存。 */
        segs.appendChild(
          segRow(
            "参考线",
            [
              { value: "", label: "关闭" },
              { value: "on", label: "最大 / 平均 / 最小" },
            ],
            nm.ref ? "on" : "",
            (v) => {
              metric.ref = v === "on";
              this._saveMetrics();
            }
          )
        );
        return el;
      };

      const groupEl = (group, gi) => {
        const el = document.createElement("div");
        el.className = "tt-metrics__group";
        el.innerHTML = `
          <div class="tt-metrics__group-head">
            <input type="text" class="tt-metrics__group-name" placeholder="大类名，可留空" maxlength="12" />
            <button class="tt-metrics__group-remove" type="button" title="删除大类"><svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><use xlink:href="#iconMin"></use></svg></button>
          </div>
          <div class="tt-metrics__group-items"></div>
          <button class="tt-metrics__item-add" type="button"><svg viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><use xlink:href="#iconAdd"></use></svg> 添加指标</button>
        `;
        const nameInput = el.querySelector(".tt-metrics__group-name");
        const itemsEl = el.querySelector(".tt-metrics__group-items");
        nameInput.value = group.name || "";
        nameInput.addEventListener("input", () => {
          group.name = nameInput.value.trim();
          this._saveMetrics();
        });
        el.querySelector(".tt-metrics__group-remove").addEventListener("click", () => {
          this.data.metricGroups.splice(gi, 1);
          this._saveMetrics();
          render();
        });
        el.querySelector(".tt-metrics__item-add").addEventListener("click", () => {
          if (!Array.isArray(group.items)) group.items = [];
          const fresh = normMetric({ match: "", color: this._pickFreeMetricColor() });
          group.items.push(fresh);
          this._saveMetrics();
          /* 新建即聚焦到匹配词 —— 这是整张卡唯一必填的一项 */
          render(fresh);
        });
        (group.items || []).forEach((m, mi) => {
          if (!m.color) m.color = this._pickFreeMetricColor();
          itemsEl.appendChild(metricEl(m, gi, mi));
        });
        return el;
      };

      const render = (focusMetric) => {
        groupsEl.replaceChildren();
        if (!Array.isArray(this.data.metricGroups)) this.data.metricGroups = [];
        this.data.metricGroups.forEach((g, gi) => groupsEl.appendChild(groupEl(g, gi)));
        if (focusMetric) {
          groupsEl.querySelectorAll('[data-f="match"]').forEach((inp) => {
            if (inp._metric === focusMetric) inp.focus();
          });
        }
      };
      render();

      wrap.querySelector(".tt-metrics__group-add").addEventListener("click", () => {
        if (!Array.isArray(this.data.metricGroups)) this.data.metricGroups = [];
        const fresh = normMetric({ match: "", color: this._pickFreeMetricColor() });
        this.data.metricGroups.push({ name: "", desc: "", items: [fresh] });
        this._saveMetrics();
        render(fresh);
      });
      return wrap;
    }

    /* 新指标 / 新大类的默认色：避开指标表里已经用掉的颜色（同 _pickFreeColor） */
    _pickFreeMetricColor() {
      const used = new Set(
        this._metrics().map((x) => String(x.metric.color || "").toLowerCase())
      );
      for (const c of PALETTE) {
        if (!used.has(c.toLowerCase())) return c;
      }
      return PALETTE[used.size % PALETTE.length] || DEFAULT_TYPE_COLOR;
    }

    /* ===================== 习惯分组管理 ===================== */

    /* 打开「习惯分组」弹窗：建组、改名、删组，把挑中的习惯点进 / 点出分组。
       骨架与类型管理共用 .tt-modal；列表短，不做拖拽。 */
    _openHabitGroupModal(onClose) {
      /* 同时只允许一个实例 */
      if (this._habitGroupModal) {
        this._habitGroupModal.remove();
        this._habitGroupModal = null;
      }
      const modal = document.createElement("div");
      modal.className = "tt-modal";
      modal.innerHTML = `
        <div class="tt-modal__backdrop"></div>
        <div class="tt-modal__panel">
          <div class="tt-modal__header">
            <span class="tt-modal__header-title">习惯分组</span>
            <button class="tt-modal__close" type="button" aria-label="关闭">×</button>
          </div>
          <div class="tt-modal__body"></div>
        </div>
      `;
      modal.querySelector(".tt-modal__body").appendChild(
        this._buildHabitGroupSettings()
      );

      const close = () => {
        document.removeEventListener("keydown", onKey, true);
        modal.remove();
        if (this._habitGroupModal === modal) this._habitGroupModal = null;
        /* 设置面板的门槛卡头部带着分组小标，关窗时刷新一份 */
        if (this._habitPickHost) this._mountHabitPicker(this._habitPickHost);
        if (typeof onClose === "function") {
          try {
            onClose();
          } catch (e) {
            console.warn(`${NAME}：习惯分组关闭回调失败`, e);
          }
        }
      };
      /* ESC 关闭（捕获阶段，免得被面板里的输入框吃掉） */
      const onKey = (e) => {
        if (e.key === "Escape") close();
      };
      document.addEventListener("keydown", onKey, true);

      modal.querySelector(".tt-modal__backdrop").addEventListener("click", close);
      modal.querySelector(".tt-modal__close").addEventListener("click", close);

      document.body.appendChild(modal);
      this._habitGroupModal = modal;
    }

    /* 构造习惯分组的管理面板：分组列表（名字 + 成员芯片）+ 添加分组。
       芯片直接复用习惯设置那套 .tt-habitpick__chip 样式，观感是一套的。 */
    _buildHabitGroupSettings() {
      const wrap = document.createElement("div");
      wrap.className = "tt-habgrp";
      wrap.innerHTML = `
        <div class="tt-habgrp__intro">把挑中的习惯归进同一个模块（比如「健康习惯」里放喝水、健身），习惯页会按分组分节展示。</div>
        <div class="tt-habgrp__groups"></div>
        <button class="tt-habgrp__add" type="button"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconAdd"></use></svg> 添加分组</button>
        <div class="tt-habgrp__hint">点习惯名把它收进 / 移出这个分组，一个习惯同时只属于一个分组。删掉的分组里成员自动回到未分组状态；没分组的习惯在习惯页里正常平铺、排在各分组后面。</div>
      `;
      const groupsEl = wrap.querySelector(".tt-habgrp__groups");

      const save = () => {
        this.data.habitGroups = this._habitGroupList();
        this._persist("保存习惯分组");
      };

      /* 单个分组盒子。name 是建盒那一刻的组名 —— 改名 / 删组后整列表重渲，
         闭包里的 name 永远和这份 DOM 对得上，不需要在原地追踪。 */
      const groupEl = (name) => {
        const el = document.createElement("div");
        el.className = "tt-habgrp__group";
        el.innerHTML = `
          <div class="tt-habgrp__head">
            <input type="text" class="tt-habgrp__name" placeholder="分组名" maxlength="20" />
            <span class="tt-habgrp__count"></span>
            <button class="tt-habgrp__remove" type="button" title="删除分组"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconMin"></use></svg></button>
          </div>
          <div class="tt-habgrp__desc">
            <input type="text" class="tt-habgrp__desc-input" placeholder="鼓励语 / 说明（可选），会显示在习惯页这个分组的标题旁" maxlength="60" />
          </div>
          <div class="tt-habgrp__members"></div>
        `;
        const nameInput = el.querySelector(".tt-habgrp__name");
        const countEl = el.querySelector(".tt-habgrp__count");
        const removeBtn = el.querySelector(".tt-habgrp__remove");
        const descInput = el.querySelector(".tt-habgrp__desc-input");
        const membersEl = el.querySelector(".tt-habgrp__members");
        nameInput.value = name;
        descInput.value = this._habitGroupDesc(name);

        /* 鼓励语：失焦 / 回车提交；清空 = 删掉这条说明 */
        descInput.addEventListener("change", () => {
          const v = String(descInput.value == null ? "" : descInput.value).trim();
          const descs = Object.assign({}, this.data.habitGroupDescs || {});
          if (v) descs[name] = v;
          else delete descs[name];
          this.data.habitGroupDescs = descs;
          save();
        });

        const habits = this._habitTypes();
        const memberNames = habits.filter((t) => this._habitGroupOf(t) === name);
        countEl.textContent = memberNames.length
          ? `${memberNames.length} 个习惯`
          : "暂无成员";

        /* 成员芯片：列出当前挑中的全部习惯，组内的亮着（显示别名，与习惯卡一致） */
        membersEl.innerHTML = habits.length
          ? habits
              .map((t) => {
                const color = this._colorOf(t) || DEFAULT_TYPE_COLOR;
                return `<button class="tt-habitpick__chip${
                  this._habitGroupOf(t) === name ? " on" : ""
                }" type="button" data-habgrp-member="${escapeHtml(t)}">
                    <span class="tt-habitpick__dot" style="background:${escapeHtml(color)}"></span>
                    <span class="tt-habitpick__name">${escapeHtml(
                      this._habitConfig(t).alias || t
                    )}</span>
                </button>`;
              })
              .join("")
          : '<span class="tt-habgrp__none">还没挑习惯 —— 先到「习惯设置 → 习惯类型」里点几个。</span>';

        membersEl.onclick = (e) => {
          const chip = e.target.closest && e.target.closest("[data-habgrp-member]");
          if (!chip) return;
          const type = chip.dataset.habgrpMember;
          /* 点亮 = 收进本组（_habitSetGroup 是整体覆盖，天然从别的组摘出）；
             再点一下 = 移出回「未分组」 */
          this._habitSetGroup(type, this._habitGroupOf(type) === name ? "" : name);
          save();
          render();
        };

        /* 改名：失焦 / 回车提交。组名是成员配置里的引用键，改名要同步所有成员 */
        nameInput.addEventListener("change", () => {
          const next = nameInput.value.trim();
          if (!next || next === name) {
            nameInput.value = name;
            return;
          }
          /* 与别的组撞名：不吞改动，恢复原名 */
          if (this._habitGroupList().indexOf(next) >= 0) {
            nameInput.value = name;
            return;
          }
          this.data.habitGroups = this._habitGroupList().map((n) =>
            n === name ? next : n
          );
          const cfgAll = this.data.habitConfig || {};
          Object.keys(cfgAll).forEach((t) => {
            if (cfgAll[t] && cfgAll[t].group === name) cfgAll[t].group = next;
          });
          /* 说明挂在组名这个键上，改名跟着搬；展开状态同理 */
          const descs = Object.assign({}, this.data.habitGroupDescs || {});
          if (descs[name] != null) {
            descs[next] = descs[name];
            delete descs[name];
          }
          this.data.habitGroupDescs = descs;
          const openMap = Object.assign({}, this.data.habitGroupExpanded || {});
          if (openMap[name] != null) {
            openMap[next] = openMap[name];
            delete openMap[name];
          }
          this.data.habitGroupExpanded = openMap;
          save();
          render();
        });

        removeBtn.addEventListener("click", () => {
          this.data.habitGroups = this._habitGroupList().filter((n) => n !== name);
          const cfgAll = this.data.habitConfig || {};
          Object.keys(cfgAll).forEach((t) => {
            if (cfgAll[t] && cfgAll[t].group === name) cfgAll[t].group = "";
          });
          const descs = Object.assign({}, this.data.habitGroupDescs || {});
          delete descs[name];
          this.data.habitGroupDescs = descs;
          const openMap = Object.assign({}, this.data.habitGroupExpanded || {});
          delete openMap[name];
          this.data.habitGroupExpanded = openMap;
          save();
          render();
        });

        return el;
      };

      const render = () => {
        groupsEl.innerHTML = "";
        this._habitGroupList().forEach((n) => groupsEl.appendChild(groupEl(n)));
      };

      wrap.querySelector(".tt-habgrp__add").addEventListener("click", () => {
        const existing = new Set(this._habitGroupList());
        let n = "新分组";
        for (let i = 2; existing.has(n); i++) n = `新分组${i}`;
        this.data.habitGroups = this._habitGroupList().concat(n);
        save();
        render();
      });

      render();
      return wrap;
    }

    /* 打开「设置」弹窗：把侧边栏 Dock 里的设置视图抽出来，做成截图那种
       「左侧导航 + 右侧内容」的原生设置版式（对齐思源设置弹窗的版式）。
       内容直接复用 _mountSettingsPanel()：它按 8 个分组构建 .tt-settings，
       这里按分组只显示其中一组；搜索时跨分组过滤行。

       层级刻意比类型管理弹窗（.tt-modal，9999）低 —— 设置里的「类型管理」
       按钮会在这个弹窗之上再开一层，不能被盖住。 */
    _openSettingsModal(groupKey) {
      /* 同时只允许一个实例 */
      if (this._settingsModal) {
        this._settingsModal.remove();
        this._settingsModal = null;
      }
      /* 左侧导航 = 右侧那几个分组本身，点某一项只显示该分组。
         key 必须与 _mountSettingsPanel 里 .tt-group__card 的 data-tt-group
         取值一一对应（insert / appearance / calendar / task / control /
         habit / metric / review），
         对应关系是反查出来的，不依赖分组在 DOM 里的先后顺序。
         icon 一律用思源自带的图标 id（清单见 appearance/icons/<主题>/icon.js），
         写错 id 会渲染成一个空框。 */
      const GROUPS = [
        { key: "insert", label: "插入设置", icon: "iconEdit" },
        { key: "appearance", label: "视图外观", icon: "iconEye" },
        { key: "calendar", label: "日历设置", icon: "iconCalendar" },
        { key: "task", label: "任务设置", icon: "iconCheck" },
        { key: "control", label: "控制设置", icon: "iconSettings" },
        { key: "habit", label: "习惯设置", icon: "iconStar" },
        { key: "metric", label: "指标设置", icon: "iconGraph" },
        { key: "review", label: "回顾设置", icon: "iconHistory" },
      ];
      const modal = document.createElement("div");
      modal.className = "tt-settings-modal";
      modal.innerHTML = `
        <div class="tt-settings-modal__backdrop"></div>
        <div class="tt-settings-modal__panel">
          <div class="tt-settings-modal__nav">
            <div class="tt-settings-modal__nav-title">
              <svg class="tt-settings-modal__nav-title-icon"><use xlink:href="#iconSettings"></use></svg>
              <span>设置</span>
            </div>
            <input class="tt-settings-modal__search" type="text" placeholder="搜索…" />
            <div class="tt-settings-modal__nav-list">
              ${GROUPS.map(
                (g, i) =>
                  `<button class="tt-settings-modal__navitem${
                    i === 0 ? " active" : ""
                  }" type="button" data-settings-group="${g.key}"><svg class="tt-settings-modal__navitem-icon"><use xlink:href="#${g.icon}"></use></svg><span>${g.label}</span></button>`
              ).join("")}
            </div>
          </div>
          <div class="tt-settings-modal__main">
            <div class="tt-settings-modal__body"></div>
          </div>
          <button class="tt-settings-modal__close" type="button" aria-label="关闭">✕</button>
        </div>
      `;
      const bodyEl = modal.querySelector(".tt-settings-modal__body");
      /* 复用设置面板内容（4 个 .tt-group，各自带标题 + 卡片） */
      this._mountSettingsPanel(bodyEl);

      const navItems = modal.querySelectorAll("[data-settings-group]");
      const searchEl = modal.querySelector(".tt-settings-modal__search");
      /* 打开时可以指定落到哪一分区：指标空态里的「去设置」直接落到「指标设置」，
         不必让用户再从第一页翻过去（传进来的 key 不合法就还是第一页） */
      let activeKey = GROUPS.some((g) => g.key === groupKey) ? groupKey : GROUPS[0].key;

      /* 切到某个分组：只显示它、其余整体隐藏。
         同时把可能被搜索改过的行显示状态恢复回来（搜索是按行打的 display:none）。 */
      const showGroup = (key) => {
        activeKey = key;
        bodyEl.querySelectorAll(".tt-row").forEach((r) => {
          r.style.display = "";
        });
        bodyEl.querySelectorAll(".tt-group").forEach((sec) => {
          const card = sec.querySelector("[data-tt-group]");
          const k = card ? card.getAttribute("data-tt-group") : "";
          sec.style.display = k === key ? "" : "none";
        });
        navItems.forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-settings-group") === key);
        });
      };
      showGroup(activeKey);

      /* 导航切换：清空搜索框（搜索态下点导航即视为退出搜索并直接切到该分组） */
      modal
        .querySelector(".tt-settings-modal__nav-list")
        .addEventListener("click", (e) => {
          const item = e.target.closest("[data-settings-group]");
          if (!item) return;
          if (searchEl) searchEl.value = "";
          showGroup(item.getAttribute("data-settings-group"));
        });

      /* 搜索：按标题 / 描述过滤行，命中的分组才显示；清空则回到当前分组 */
      if (searchEl) {
        searchEl.addEventListener("input", () => {
          const q = searchEl.value.trim().toLowerCase();
          if (!q) {
            showGroup(activeKey);
            return;
          }
          bodyEl.querySelectorAll(".tt-group").forEach((sec) => {
            let any = false;
            sec.querySelectorAll(".tt-row").forEach((row) => {
              const hit = row.textContent.toLowerCase().indexOf(q) >= 0;
              row.style.display = hit ? "" : "none";
              if (hit) any = true;
            });
            sec.style.display = any ? "" : "none";
          });
          navItems.forEach((b) => b.classList.remove("active"));
        });
      }

      const close = () => {
        document.removeEventListener("keydown", onKey, true);
        /* 取色面板挂在 body 上，不随弹窗一起销毁，得手动收掉 */
        if (typeof this._closeColorPicker === "function") this._closeColorPicker();
        modal.remove();
        if (this._settingsModal === modal) this._settingsModal = null;
        /* 设置里可能改过类型 / 颜色，关窗后重绘已打开的日历标签页 */
        this._refreshCalendarTabs();
      };
      /* ESC 关闭。类型管理弹窗可能叠在这层之上（设置里的「类型管理」按钮），
         那一下 ESC 交给它，避免一次按键把两层一起关掉。 */
      const onKey = (e) => {
        if (e.key !== "Escape") return;
        /* 类型管理 / 回顾设置可能叠在这层之上，那一下 ESC 交给上面那层，
           避免一次按键把两层一起关掉。 */
        if (this._typesModal || this._reviewSettingsModal) return;
        close();
      };
      document.addEventListener("keydown", onKey, true);

      modal
        .querySelector(".tt-settings-modal__backdrop")
        .addEventListener("click", close);
      modal
        .querySelector(".tt-settings-modal__close")
        .addEventListener("click", close);

      document.body.appendChild(modal);
      this._settingsModal = modal;
    }

    /* ===================== 记录类型管理 ===================== */

    /* 取一个尚未在用户配置中出现过的调色板颜色，作为新建分组或类型的默认色 */
    _pickFreeColor() {
      const used = new Set();
      (this.data.typeGroups || []).forEach((g) => {
        if (g.color) used.add(g.color.toLowerCase());
        (g.items || []).forEach((i) => {
          if (i.color) used.add(i.color.toLowerCase());
        });
      });
      for (const c of PALETTE) {
        if (!used.has(c.toLowerCase())) return c;
      }
      const total = (this.data.typeGroups || []).reduce(
        (n, g) => n + 1 + (g.items || []).length,
        0
      );
      return PALETTE[total % PALETTE.length];
    }

    /* 类型 → 颜色；未收录使用默认灰 */
    _colorOf(type) {
      return this._typeColorOf(type) || DEFAULT_TYPE_COLOR;
    }

    /* 按名字在类型表里找颜色；**表里没有这个名字就返回空串**。
       单独拆出来是为了让调用方能区分「查不到」与「查到了、就是默认灰」：
       指标跟类型色这件事上，这个区别决定了「跟不跟」（见 _metricColorOf）。 */
    _typeColorOf(type) {
      const name = String(type == null ? "" : type).trim();
      if (!name) return "";
      for (const g of this.data.typeGroups || []) {
        const hit = (g.items || []).find(
          (i) => i.name === name && typeof i.color === "string" && i.color
        );
        if (hit) return hit.color;
      }
      return "";
    }

    /* 一个类型在「时间区间统计」里扮演的角色：normal / off / anchor
       （三档的含义见文件顶部 TYPE_STAT_OPTIONS 那段说明）。
       表里没这个名字、或这一项没标过 → normal，
       所以在类型管理里删掉某个类型 / 改名之后，老记录不会算出奇怪的结果。
       时间轴、日历、表格、时长统计、习惯、间隔属性的判定都走这一个，
       口径只有这一处，不会出现「这个视图算进去了、那个没算」。 */
    _typeStatRole(type) {
      const name = String(type == null ? "" : type).trim();
      if (!name) return DEFAULT_TYPE_STAT;
      for (const g of this.data.typeGroups || []) {
        const hit = (g.items || []).find((i) => i.name === name);
        if (hit) return normTypeStat(hit.stat);
      }
      return DEFAULT_TYPE_STAT;
    }

    /* 构造类型管理的设置面板：分组 + 分组描述 + 内联类型芯片 */
    _buildTypeSettings() {
      const wrap = document.createElement("div");
      wrap.className = "tt-types";
      wrap.innerHTML = `
        <div class="tt-types__intro">记录的类型，用于进行醒目提醒。主要分为四大类：</div>
        <div class="tt-types__groups"></div>
        <button class="tt-types__group-add" type="button"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconAdd"></use></svg> 添加分组</button>
        <div class="tt-types__stat">
          <div class="tt-types__stat-head">统计口径</div>
          <div class="tt-types__stat-desc">只管时间区间怎么算，记录本身照常保留（列表、日历、习惯、指标都不受影响）。点一下切换。</div>
          <div class="tt-types__stat-chips"></div>
          <div class="tt-types__stat-legend">
            <span class="tt-types__stat-legenditem"><span class="tt-types__stat-tag is-off">只记录</span>不计入任何间隔，邻居跨过它接着算</span>
            <span class="tt-types__stat-legenditem"><span class="tt-types__stat-tag is-anchor">起点</span>穿过它的那段不算，从它重新计时</span>
          </div>
        </div>
        <button class="tt-types__reset" type="button">重置为默认</button>
        <div class="tt-types__hint">颜色变更会立即保存；旧记录的底色需重新执行「扫描并打标」才会刷新。</div>
      `;
      const groupsEl = wrap.querySelector(".tt-types__groups");
      const statChipsEl = wrap.querySelector(".tt-types__stat-chips");

      /* —— 类型芯片的统计口径：每个类型一枚芯片，点一下在
            普通 › 只记录 › 起点 三档之间轮转 ——
         口径存在类型项自己身上（item.stat），但入口放在这里另起一块，
         不动上面那排类型芯片的版式（一行五枚，加控件就得重排）。
         芯片上的档位后缀（只记录 / 起点）由 CSS 的 ::after 生成，不再往 DOM 里塞文字。 */
      const renderStatChips = () => {
        if (!statChipsEl) return;
        statChipsEl.innerHTML = "";
        const seen = new Set();
        let any = false;
        (this.data.typeGroups || []).forEach((g) => {
          (g.items || []).forEach((item) => {
            const name = ((item && item.name) || "").trim();
            /* 同名的类型在多处出现只画一枚（配色与统计口径都按首次出现的算） */
            if (!name || seen.has(name)) return;
            seen.add(name);
            any = true;
            const btn = document.createElement("button");
            btn.type = "button";
            const stat = normTypeStat(item.stat);
            btn.className = `tt-types__stat-chip is-${stat}`;
            btn.textContent = name;
            btn.title = TYPE_STAT_TIPS[stat];
            btn.addEventListener("click", () => {
              const cur = normTypeStat(item.stat);
              item.stat = cur === "normal" ? "off" : cur === "off" ? "anchor" : "normal";
              this._saveTypes();
              renderStatChips();
              /* 间隔口径变了：全部记录文档的间隔属性重算一遍 */
              this._backfillIntervalAttrs();
            });
            statChipsEl.appendChild(btn);
          });
        });
        if (!any) {
          statChipsEl.innerHTML =
            '<span class="tt-types__stat-empty">还没有类型，先在上面加一个</span>';
        }
      };

      /* 给 input 按字数设一个 size。宽度现在由样式表的网格布局接管
         （名字框 flex 撑满芯片中间那段、长了截成省略号），
         size 只影响「还没套上样式」的那一瞬，留着免得挤成一条。 */
      const fitInput = (input, min = 2) => {
        input.size = Math.max(min, (input.value || "").length);
      };

      /* 单个类型芯片 */
      const itemEl = (item, gIdx, iIdx) => {
        const el = document.createElement("div");
        el.className = "tt-types__item";
        el.innerHTML = `
          <button type="button" class="tt-types__item-color" title="点击选择颜色"></button>
          <input type="text" class="tt-types__item-name" placeholder="类型名" maxlength="20" />
          <button class="tt-types__item-remove" type="button" title="删除该类型"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconMin"></use></svg></button>
        `;
        const colorInput = el.querySelector(".tt-types__item-color");
        const nameInput = el.querySelector(".tt-types__item-name");
        const removeBtn = el.querySelector(".tt-types__item-remove");

        this._initColorPicker(colorInput, {
          color: item.color || DEFAULT_TYPE_COLOR,
          onChange: (hex) => {
            item.color = hex;
            this._saveTypes();
          },
        });
        nameInput.value = item.name || "";
        fitInput(nameInput, 4);

        nameInput.addEventListener("input", () => {
          item.name = nameInput.value.trim();
          fitInput(nameInput, 4);
          this._saveTypes();
          /* 改名后下面「统计口径」那排芯片的标签跟着走（口径存在类型项上，不会掉） */
          renderStatChips();
        });
        removeBtn.addEventListener("click", () => {
          this.data.typeGroups[gIdx].items.splice(iIdx, 1);
          this._saveTypes();
          this._refreshTypeSettingsList();
        });
        return el;
      };

      /* 单个分组 */
      const groupEl = (group, gIdx) => {
        const el = document.createElement("div");
        el.className = "tt-types__group";
        el.innerHTML = `
          <div class="tt-types__group-head">
            <input type="text" class="tt-types__group-name" placeholder="分组名" maxlength="20" />
            <button type="button" class="tt-types__group-color" title="分组颜色"></button>
            <button class="tt-types__group-remove" type="button" title="删除分组"><svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><use xlink:href="#iconMin"></use></svg></button>
          </div>
          <div class="tt-types__group-desc">
            <input type="text" class="tt-types__group-desc-input" placeholder="分组描述" maxlength="120" />
          </div>
          <div class="tt-types__group-items"></div>
        `;
        const nameInput = el.querySelector(".tt-types__group-name");
        const colorInput = el.querySelector(".tt-types__group-color");
        const descInput = el.querySelector(".tt-types__group-desc-input");
        const removeBtn = el.querySelector(".tt-types__group-remove");
        const itemsEl = el.querySelector(".tt-types__group-items");

        nameInput.value = group.name || "";
        descInput.value = group.desc || "";
        nameInput.style.color = group.color || "var(--b3-theme-on-background)";
        fitInput(nameInput, 3);
        fitInput(descInput, 6);

        const applyGroupColor = () => {
          nameInput.style.color = group.color || "var(--b3-theme-on-background)";
        };

        /* 分组名文字跟着分组色走，改色时一并刷新 */
        this._initColorPicker(colorInput, {
          color: group.color || DEFAULT_TYPE_COLOR,
          onChange: (hex) => {
            group.color = hex;
            applyGroupColor();
            this._saveTypes();
          },
        });
        nameInput.addEventListener("input", () => {
          group.name = nameInput.value.trim();
          fitInput(nameInput, 3);
          this._saveTypes();
        });
        descInput.addEventListener("input", () => {
          group.desc = descInput.value.trim();
          fitInput(descInput, 6);
          this._saveTypes();
        });
        removeBtn.addEventListener("click", () => {
          this.data.typeGroups.splice(gIdx, 1);
          this._saveTypes();
          this._refreshTypeSettingsList();
        });

        /* 分组内「+」按钮 */
        const addBtn = document.createElement("button");
        addBtn.className = "tt-types__item-add";
        addBtn.type = "button";
        addBtn.title = "添加类型";
        addBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconAdd"></use></svg>';
        addBtn.addEventListener("click", () => {
          /* 新类型的颜色跟所属分组走：分组色缺失时用同一个兜底色
             （与分组色块的显示保持一致），不从调色板另取 ——
             那会出现「分组是灰的、新类型却是蓝的」这种对不上的情况。 */
          group.items.push({
            name: "",
            color: group.color || DEFAULT_TYPE_COLOR,
          });
          this._saveTypes();
          this._refreshTypeSettingsList();
        });
        itemsEl.appendChild(addBtn);

        group.items.forEach((item, iIdx) => {
          itemsEl.appendChild(itemEl(item, gIdx, iIdx));
        });

        return el;
      };

      const render = () => {
        groupsEl.innerHTML = "";
        this.data.typeGroups.forEach((g, i) => groupsEl.appendChild(groupEl(g, i)));
        /* 增删类型 / 重置为默认之后，统计口径那排芯片要跟着重铺 */
        renderStatChips();
      };

      /* 暴露给删除按钮复用：重新渲染整个列表（避免 splice 后 index 漂移） */
      this._refreshTypeSettingsList = render;

      wrap.querySelector(".tt-types__group-add").addEventListener("click", () => {
        const color = this._pickFreeColor();
        this.data.typeGroups.push({
          name: "",
          color,
          desc: "",
          items: [],
        });
        this._saveTypes();
        render();
      });
      wrap.querySelector(".tt-types__reset").addEventListener("click", () => {
        this.data.typeGroups = DEFAULT_TYPE_GROUPS.map((g) => ({
          name: g.name,
          color: g.color,
          desc: g.desc,
          items: g.items.map((i) => ({ ...i })),
        }));
        this._saveTypes();
        render();
      });

      render();
      return wrap;
    }

    /* 插件数据统一落盘入口。
       写盘前会把「还没起名字的类型」剔掉 —— 那只是编辑过程中的占位，不该落库
       （这类空类型在下次启动时本来也会被丢掉，落库只会让磁盘数据比界面上更旧）。 */
    _persist(tag = "保存类型配置") {
      this._typesDirty = false;
      const groups = (this.data.typeGroups || []).map((g) => ({
        name: g.name,
        color: g.color,
        desc: g.desc,
        items: (g.items || [])
          .filter((i) => i && i.name)
          .map((i) => ({ name: i.name, color: i.color, stat: normTypeStat(i.stat) })),
      }));
      /* 指标表一起归一化后再落盘：没名字的指标（用户正在输入的中间态）会被丢掉，
         免得存进一份带空名的配置，下次打开弹窗多出一个无名卡片 */
      const metricGroups = normMetricGroups(this.data.metricGroups);
      this.saveData(
        DATA_KEY,
        Object.assign({}, this.data, { typeGroups: groups, metricGroups })
      ).catch((e) => console.warn(`${NAME}：${tag}失败`, e));
    }

    /* 把攒着的改动落盘（关窗、插件卸载时用）。
       没有攒下的改动就不写 —— 写盘会让思源重载插件，无谓地写会自己转圈。 */
    _flushTypes() {
      if (!this._typesDirty) return;
      this._persist("保存类型配置");
    }

    /* 类型表变更：只改内存，不写盘 —— 写 petal 文件会被思源侦测到并重载插件，
       编辑期间写盘会把当前这个弹窗直接打断。落盘统一推迟到关窗 / 插件卸载。
       样式与 Dock 用内存数据即时重绘，所以界面上的改动是立刻可见的。 */
    _saveTypes() {
      this._typesDirty = true;
      /* 类型配色变更后重建标记样式 */
      this._ensureMarkStyle();
      /* 类型颜色变更后，用缓存即时重绘 Dock 时间轴，让新颜色立即生效 */
      if (this._lifeLogDockEl && this._lifelogDockCache) {
        try {
          const listEl = this._lifeLogDockEl.querySelector("#north-lifelog-dock-list");
          if (listEl && listEl.style.display !== "none") {
            this._renderLifeLogDockList(listEl, this._lifelogDockCache);
          }
        } catch (e) {}
      }
    }

    /* scope 可选：传入设置容器时在该容器内找笔记本下拉（设置面板被「设置弹窗」
       设置面板仅用于设置弹窗，各自刷新各自的那一份，不互相抢 this.notebookCddl）。 */
    async _refreshNotebooks(scope) {
      const cddl =
        scope && typeof scope.querySelector === "function"
          ? scope.querySelector(".tt-cddl")
          : this.notebookCddl;
      if (!cddl) return;
      const popup = cddl.querySelector(".tt-cddl__popup");
      const valueEl = cddl.querySelector(".tt-cddl__value");
      if (!popup || !valueEl) return;
      const esc = (s) =>
        String(s).replace(
          /[&<>"']/g,
          (c) =>
            ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
        );
      try {
        const resp = await this._request("/api/notebook/lsNotebooks", {});
        const notebooks =
          resp.data && Array.isArray(resp.data.notebooks)
            ? resp.data.notebooks
            : [];
        const current = (this.data.notebook || "").trim();
        const items = [
          { id: "", name: "请选择笔记本" },
          ...notebooks.map((nb) => ({
            id: nb.id,
            name: nb.closed ? `${nb.name}（已关闭）` : nb.name,
          })),
        ];
        popup.innerHTML = items
          .map(
            (o) =>
              `<div class="tt-cddl__item${o.id === current ? " active" : ""}" data-value="${esc(o.id)}">${esc(o.name)}</div>`
          )
          .join("");
        const cur = items.find((o) => o.id === current);
        valueEl.textContent = cur ? cur.name : "请选择笔记本";
      } catch (e) {
        console.warn(`${NAME}：读取笔记本列表失败`, e);
      }
    }

    _openSettings() {
      /* 设置现已统一为弹窗（左侧导航 + 右侧内容），不再依赖侧栏 Dock 页签 */
      this._openSettingsModal();
    }

    /* ============================================================
     * LifeLog Dock 侧边栏视图（1:1 复刻「轻语」）
     * - 页签：记录 / 清单 / 统计 / 回顾；右侧工具：打开日历标签页 / 刷新
     * - 记录视图：周历条（本周）+ 时间轴 + 悬浮添加按钮
     * - 回顾视图：与工作台「回顾」分类同源的一批旧记录 + 按年足迹
     * - 数据源：custom-<前缀>-* 块属性（轻迹自己的打标体系，前缀可在设置中自定义）
     * ============================================================ */

    /* 主题模式（明 / 暗），决定类型颜色文本钳制 */
    _themeMode() {
      const el = document.documentElement;
      return (el && el.getAttribute("data-theme-mode")) || "light";
    }

    /* 把 #rrggbb 转成 hsl 数组 */
    _hexToHsl(hex) {
      const m = String(hex || "").match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
      if (!m) return null;
      const r = parseInt(m[1], 16) / 255;
      const g = parseInt(m[2], 16) / 255;
      const b = parseInt(m[3], 16) / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      let h = 0;
      let s = 0;
      const l = (max + min) / 2;
      const d = max - min;
      if (d !== 0) {
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        else if (max === g) h = ((b - r) / d + 2) / 6;
        else h = ((r - g) / d + 4) / 6;
      }
      return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
    }

    /* 记录类型在 Dock 中的文本颜色：
       取 data.types 映射色，转 HSL 后按明暗主题钳制亮度，保证可读。 */
    _dockTypeColor(type) {
      if (!type) return "";
      const hex = this._colorOf(type) || DEFAULT_TYPE_COLOR;
      const hsl = this._hexToHsl(hex);
      if (!hsl) return hex;
      const maxL = this._themeMode() === "dark" ? 60 : 39;
      if (hsl[2] > maxL) hsl[2] = maxL;
      return `hsl(${hsl[0]}, ${hsl[1]}%, ${hsl[2]}%)`;
    }

    /* 分组在 Dock 统计里的颜色：
       优先用分组自己配的色（那是用户给这一类生活定的身份色），
       没配 / 配的不是合法颜色时，借组内第一个类型的色，
       再没有就落回默认灰。环形图靠它区分扇区。 */
    _dockGroupColor(group) {
      const hex = String((group && group.color) || "").trim();
      if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) return hex;
      const items = (group && group.types) || [];
      for (let i = 0; i < items.length; i++) {
        const c = this._dockTypeColor(items[i].name);
        if (c) return c;
      }
      return DEFAULT_TYPE_COLOR;
    }

    /* 把本地存储里那份 Dock 存档校正成当前代码里的样子：标题 + 快捷键。
       为什么需要：思源在 addPluginDock 里会拿 window.siyuan.storage["local-plugin-docks"]
       里已有的条目**整份覆盖** plugin.docks[key].config（见 app/src/plugin/loader.ts），
       本意是保住用户在界面上调过的位置 / 尺寸 / 显隐 —— 副作用是插件改过标题之后，
       老用户那边永远显示第一次注册时存下的旧名（轻迹曾叫「时迹」，就是这么被冻住的）。
       所以这里在 addDock **之前**校正内存里那份存档：只动 title 与 hotkey 两个字段，
       位置 / 尺寸 / 显隐原样保留，用户调过的面板状态不丢；也刻意不落盘
       （不写用户工作空间里的 local.json），每次启动校正一次即可，代价为零。
       时机很关键：addDock 跑完之后 config 已经被存档覆盖，那时候再改就晚了。 */
    _syncDockMeta() {
      try {
        const store = window.siyuan && window.siyuan.storage;
        const bucket = store && store["local-plugin-docks"];
        const mine = bucket && bucket[this.name];
        const rec = mine && mine[this.name + DOCK_TYPE];
        if (!rec) return;
        if (rec.title !== DOCK_TITLE) rec.title = DOCK_TITLE;
        /* 快捷键同理：存档里存的是第一次注册时的值（轻迹那份是空串），
           不校正的话 addPluginDock 会把它盖回 config.hotkey，面板那行就一直没有快捷键。 */
        if (rec.hotkey !== DOCK_HOTKEY) rec.hotkey = DOCK_HOTKEY;
      } catch (e) {
        console.warn(`${NAME}：校正 Dock 配置失败`, e);
      }
    }

    /* Dock 初始化：记录元素并渲染整块视图 */
    _initLifeLogDock(dock) {
      if (!dock || !dock.element) return;
      this._lifeLogDockEl = dock.element;
      this._dockActiveView = "records";
      /* 应用紧凑模式 class */
      this._applyDockCompact();
      this._renderLifeLogDockContent(dock.element);
      /* 应用「Dock 侧边栏显示」开关：插件注册时若用户关着，立刻把入口藏掉 */
      this._applyDockVisibility();
    }

    /* 由「Dock 侧边栏显示」开关驱动：控制 LifeLog 在思源侧栏的入口（dock 栏按钮）。
       关键事实：addDock 返回的是描述对象 {id,config,model}，没有 show/hide 方法，
       所以这里直接操作 DOM —— 显隐侧栏 dock 栏按钮（.dock__item[data-type]）。

       **面板容器不在这里藏**（这里踩过坑）：思源切换面板显隐靠的是自己那层状态，
       压不过元素上的内联 `display:none`。一旦给 dock.element 写上内联隐藏，
       面板其实被打开了、却永远看不见 —— 表现出来就是「按快捷键没反应」。
       所以只藏入口按钮，面板的开合交给思源自己的开关（快捷键走的也是那一套）。 */
    _applyDockVisibility() {
      const type = this.name + DOCK_TYPE;
      const apply = () => {
        /* 侧栏 dock 栏上的入口按钮：隐藏后用户无法从侧栏打开本面板 */
        const btn = document.querySelector(
          '.dock__item[data-type="' + type + '"]'
        );
        if (btn) {
          btn.style.display = this.data.dockVisible ? "" : "none";
        }
      };
      apply();
      /* 兜底清一次旧版本留下的内联隐藏：老代码给面板写过 display:none，
         元素上还带着的话，面板照样出不来 */
      if (this._lifeLogDockEl && this._lifeLogDockEl.style.display === "none") {
        this._lifeLogDockEl.style.display = "";
      }
      /* 开关关闭时如果面板正开着，顺手收起它 —— 是「收起」而不是「藏起来」 */
      if (!this.data.dockVisible) this._collapseLifeLogDock();
      /* 侧栏按钮可能晚于 onLayoutReady 渲染，关闭状态下多试几帧兜底 */
      if (!this.data.dockVisible) {
        let tries = 0;
        const tick = () => {
          apply();
          if (tries++ < 30) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }
    }

    /* 收起侧栏的轻迹面板：只在它**确实展开着**的时候动手 ——
       否则这一下反而会把它打开。走思源自己的开关（跟快捷键同一套逻辑），
       不碰内联 display。 */
    _collapseLifeLogDock() {
      const el = this._lifeLogDockEl;
      if (!el || !el.getBoundingClientRect().width) return;
      const type = this.name + DOCK_TYPE;
      const btn = document.querySelector('.dock__item[data-type="' + type + '"]');
      if (btn) {
        btn.click();
        return;
      }
      try {
        const L =
          (window.siyuan && window.siyuan.layout) ||
          (this.app && this.app.layout);
        if (!L) return;
        for (const area of [L.leftDock, L.rightDock, L.bottomDock]) {
          if (area && area.data && area.data[type]) {
            area.toggleModel(type, false, false);
            return;
          }
        }
      } catch (e) {}
    }

    /* 把「Dock 栏紧凑模式」状态反映到 dock 根元素 class 上。
       类名必须与 index.css 末尾「Dock 紧凑模式（最终覆盖）」一致：
       .north-luna-lifelog-dock-root.north-lifelog-dock-compact 下的全部规则。
       根元素同时带 north-luna-lifelog-dock-root，因此选择器用 3 个类，
       才能稳定压过前面那些 2 个类的基础覆盖规则。 */
    _applyDockCompact() {
      if (!this._lifeLogDockEl) return;
      this._lifeLogDockEl.classList.toggle(
        "north-lifelog-dock-compact",
        !!this.data.dockCompact
      );
    }

    /* 渲染 Dock 主体（页签 + 周历 + 时间轴 + 统计 + 回顾 + FAB + 弹层） */
    _renderLifeLogDockContent(root) {
      if (!root) return;
      root.classList.add("fn__flex-1", "fn__flex-column", "north-luna-lifelog-dock-root");
      root.innerHTML = `<div class="fn__flex-1 fn__flex-column north-lifelog-dock-body">
            <div class="north-lifelog-dock-header">
                <div class="north-lifelog-dock-tabs">
                    <button class="north-lifelog-dock-tab active" data-dock-tab="records" id="lifelog-dock-tab-records">记录</button>
                    <button class="north-lifelog-dock-tab" data-dock-tab="list" id="lifelog-dock-tab-list">清单</button>
                    <button class="north-lifelog-dock-tab" data-dock-tab="stats" id="lifelog-dock-tab-stats">统计</button>
                    <button class="north-lifelog-dock-tab" data-dock-tab="review" id="lifelog-dock-tab-review">回顾</button>
                </div>
                <div class="north-lifelog-dock-tools">
                    <button class="north-lifelog-dock-tool" id="lifelog-dock-open-calendar" data-tip="在标签页中打开日历">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="17" height="17"><use xlink:href="#iconCalendar"></use></svg>
                    </button>
                    <button class="north-lifelog-dock-tool" id="north-lifelog-dock-refresh" data-tip="刷新">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="17" height="17"><use xlink:href="#iconRefresh"></use></svg>
                    </button>
                </div>
            </div>
            <div class="north-lifelog-calendar-week-strip" id="lifelog-dock-week-strip"></div>
            <div class="fn__flex-1 north-lifelog-timeline" id="north-lifelog-dock-list">
                <div class="north-lifelog-timeline-empty">加载中…</div>
            </div>
            <div class="fn__flex-1 north-lifelog-dock-stats" id="north-lifelog-dock-stats" style="display:none"></div>
            <div class="fn__flex-1 north-lifelog-dock-listview" id="north-lifelog-dock-listview" style="display:none">
                <div class="north-lifelog-lv-empty">加载中…</div>
            </div>
            <div class="fn__flex-1 north-lifelog-dock-review" id="north-lifelog-dock-review" style="display:none"></div>
            <button class="north-lifelog-dock-fab" id="lifelogDockFab" data-tip="添加记录">
                <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><use xlink:href="#iconAdd"></use></svg>
            </button>
            <div class="north-lifelog-pick-overlay" id="lifelogDockPickOverlay" style="display:none">
                <div class="north-lifelog-pick-bg"></div>
                <div class="north-lifelog-pick-panel" id="lifelogDockPickPanel" role="dialog" aria-modal="true" aria-labelledby="lifelogDockPickTitle">
                    <div class="north-lifelog-pick-title" id="lifelogDockPickTitle">选择类型</div>
                    <div class="north-lifelog-pick-types" id="lifelogDockPickTypes"></div>
                    <button class="north-lifelog-pick-close" id="lifelogDockPickClose">取消</button>
                </div>
            </div>
            <div class="north-lifelog-input-modal" id="lifelogDockInputModal" style="display:none">
                <div class="north-lifelog-input-modal-bg"></div>
                <div class="north-lifelog-input-modal-body">
                    <div class="north-lifelog-input-modal-header">
                        <span class="north-lifelog-input-modal-type" id="lifelogDockInputModalType"></span>
                        <span class="north-lifelog-input-modal-time" id="lifelogDockInputModalTime"></span>
                    </div>
                    <textarea class="north-lifelog-input-modal-textarea" id="lifelogDockInputModalTextarea" placeholder="输入内容..." rows="3"></textarea>
                    <div class="north-lifelog-input-modal-actions">
                        <button class="north-lifelog-input-modal-back" id="lifelogDockInputModalBack">返回</button>
                        <button class="north-lifelog-input-modal-cancel" id="lifelogDockInputModalCancel">取消</button>
                        <button class="north-lifelog-input-modal-submit" id="lifelogDockInputModalSubmit">记录</button>
                    </div>
                </div>
            </div>
        </div>`;

      /* 按当前状态统一排布各面板显隐 */
      this._layoutLifeLogDock(root);
      /* 渲染周历条并绑定点击 */
      this._renderLifeLogDockCalendar(root);
      this._bindLifeLogDockCalendar(root);
      /* 悬浮提示：替掉日历格 / 热力图 / 日历按钮上的原生 title */
      this._bindDockTooltip(root);
      /* 加载数据并渲染 */
      this._refreshLifeLogDockContent();
      /* 绑定刷新按钮 */
      const refreshBtn = root.querySelector("#north-lifelog-dock-refresh");
      if (refreshBtn) {
        refreshBtn.addEventListener("click", () => {
          this._refreshLifeLogDockContent(true);
          if (this._dockActiveView === "stats") this._renderLifeLogDockStats(root);
          if (this._dockActiveView === "review") this._renderLifeLogDockReview(root);
        });
      }
      /* 绑定顶部页签切换（记录 / 清单 / 统计 / 回顾）。
         「日历」不参与 Dock 内部切换 —— 它是打开思源标签页的入口，
         已经挪到工具区做成图标按钮（#lifelog-dock-open-calendar），
         不带 data-dock-tab，因此不在这批页签里。 */
      const tabs = root.querySelectorAll(".north-lifelog-dock-tab");
      tabs.forEach((tab) => {
        tab.addEventListener("click", () => {
          const target = tab.dataset.dockTab;
          if (!target) return;
          /* 已经停留在该页时无需重渲染 */
          if (target === this._dockActiveView) return;
          this._dockActiveView = target;
          this._layoutLifeLogDock(root);
          if (target === "stats") this._renderLifeLogDockStats(root);
          /* 清单视图每次切进来都重画一遍：它比记录视图多算了「每日小结」，
             趁切换时用缓存重算，用户看到的永远是当前数据。 */
          if (target === "list") this._renderLifeLogDockListView();
          /* 回顾同理：它只做纯计算（缓存里挑几条 + 按年分桶），
             每次切进来重画一遍，跨过零点 / 换周期后不会停在上一批。 */
          if (target === "review") this._renderLifeLogDockReview(root);
        });
      });
      /* 「日历」：在思源标签页里打开日历视图 */
      const openCalBtn = root.querySelector("#lifelog-dock-open-calendar");
      if (openCalBtn) {
        openCalBtn.addEventListener("click", () => this._openCalendarTab());
      }
      /* 绑定 Dock 悬浮添加按钮点击 */
      this._bindLifeLogDockFabClick(root);
    }

    /* 按 _dockActiveView 统一排布面板显隐 */
    _layoutLifeLogDock(root) {
      const records = this._dockActiveView === "records";
      const stats = this._dockActiveView === "stats";
      const listView = this._dockActiveView === "list";
      const review = this._dockActiveView === "review";
      const strip = root.querySelector("#lifelog-dock-week-strip");
      const listEl = root.querySelector("#north-lifelog-dock-list");
      const statsEl = root.querySelector("#north-lifelog-dock-stats");
      const lvEl = root.querySelector("#north-lifelog-dock-listview");
      const rvEl = root.querySelector("#north-lifelog-dock-review");
      const fab = root.querySelector("#lifelogDockFab");
      const tabs = root.querySelectorAll(".north-lifelog-dock-tab");
      if (strip) strip.style.display = records ? "" : "none";
      if (listEl) listEl.style.display = records ? "" : "none";
      if (lvEl) lvEl.style.display = listView ? "" : "none";
      if (statsEl) statsEl.style.display = stats ? "" : "none";
      if (rvEl) rvEl.style.display = review ? "" : "none";
      /* 「添加记录」的悬浮按钮只在记录视图出现：其余几页铺的都是聚合结果，
         在回顾页上摆一个 + 会让人以为「点一下能新建一条回顾」 */
      if (fab) fab.style.display = records ? "" : "none";
      tabs.forEach((t) => {
        const on = t.dataset.dockTab === this._dockActiveView;
        t.classList.toggle("active", !!on);
      });
    }

    /* ===================== Dock「回顾」视图 =====================
       与工作台「回顾」分类同源：同一份记录缓存、同一套挑选规则
       （_reviewPicks：往年同期优先 → 不够再从池子里随机补齐，
       种子是「周期 + 换批序号」，所以侧栏与标签页看到的是同一批）。
       区别只在排版 —— 侧栏通常只有 260px 宽，工作台那张卡的
       62px 日期列、12px 间距、卡片外框在这里都放不下，
       所以另写一套窄版结构（north-dock-rv-*），数据层完全复用。
       ─────────────────────────────────────────────────────────── */

    /* 把面板内容重画一遍。box 是持久的，点击监听只在 box 上挂一次。 */
    _renderLifeLogDockReview(root, keepScroll) {
      const el = root || this._lifeLogDockEl;
      if (!el) return;
      const box = el.querySelector("#north-lifelog-dock-review");
      if (!box) return;
      const prevTop = box.scrollTop;
      box.innerHTML = this._buildLifeLogDockReviewHtml();
      /* 切到回顾页 / 换一批时回到顶部：否则上一次浏览留下的 scrollTop
         会把卡头「回顾 / 共 N 条」顶出可视区，看起来像标题被裁掉了。
         后台数据刷新（keepScroll）则保留阅读位置，不打断正在看的内容。 */
      box.scrollTop = keepScroll ? prevTop : 0;
      this._bindLifeLogDockReview(box, el);
      this._syncReviewOverflow(box);
    }

    /* 回顾设置变动后同步侧栏：只在正停在回顾页时才需要重画
       （不在回顾页的话，下次切进来一定会重画）。 */
    _refreshDockReview() {
      if (!this._lifeLogDockEl) return;
      if (this._dockActiveView !== "review") return;
      this._renderLifeLogDockReview(this._lifeLogDockEl);
    }

    /* 侧栏回顾页的 HTML。四种状态各给一套：
         开关关着 → 说明 + 去设置；数据还没到 → 加载中；
         池子空 → 按「一条记录都没有」和「被范围筛空」分开说；正常 → 列表 + 足迹。 */
    _buildLifeLogDockReviewHtml() {
      if (!this._reviewOn()) {
        return `<div class="north-dock-rv-empty">回顾关着。<br>去「设置 → 回顾设置」打开，这里就会跟着翻旧账。<button class="north-dock-rv-btn" type="button" data-dock-rv-act="settings">去设置</button></div>`;
      }
      /* 缓存还没回来（首次打开侧栏的一瞬间）：不摆"写几天记录"的假空态 */
      if (!Array.isArray(this._lifelogDockCache)) {
        return `<div class="north-dock-rv-empty">加载中…</div>`;
      }
      /* 侧栏没有顶栏那排类型筛选，所以这里**不跟**它走
         （ignoreScreen = true）。否则在标签页筛了「阅读」再回到侧栏，
         会看到一堆只剩阅读的"旧账"，而侧栏里没有任何地方能看出被筛过、
         也没地方取消 —— 那才是最费解的状态。 */
      const { picks, poolSize, period } = this._reviewPicks(true);
      const head = `<div class="north-dock-rv-head">
                <span class="north-dock-rv-title">回顾</span>
                <span class="north-dock-rv-headright">
                    <span class="north-dock-rv-sub">${
                      poolSize ? `共 ${poolSize} 条旧记录` : "还没有可回顾的记录"
                    }</span>
                    ${
                      poolSize
                        ? `<button class="north-dock-rv-next north-dock-rv-next-top" type="button" data-dock-rv-act="next" data-tip="同一周期内再抽一批旧记录">换一批</button>`
                        : ""
                    }
                </span>
            </div>
            ${
              poolSize
                ? `<div class="north-dock-rv-period">${escapeHtml(period.label)}</div>`
                : ""
            }`;
      if (!picks.length) {
        const hasAny = this._metricRecords().length > 0;
        return `${head}<div class="north-dock-rv-empty">${
          hasAny
            ? "这个范围里还没有可回顾的记录，把「回顾范围」放宽看看"
            : "写几天记录，这里就会开始翻旧账了"
        }</div>`;
      }
      const rows = picks
        .map((r) => {
          const color = this._calRecordColor(r) || DEFAULT_TYPE_COLOR;
          const isTask = this._isTaskRecord(r);
          const done = !!r.done;
          const content = this._brToSpace(r.content);
          const expanded = this._isReviewExpanded(r.id);
          const id = escapeHtml(r.id || "");
          return `<div class="north-dock-rv-item${
            done ? " is-done" : ""
          }${expanded ? " is-expanded" : ""}" role="button" tabindex="0" style="--tt-c:${escapeHtml(
            color
          )}" data-review-item data-review-id="${id}" data-dock-rv-id="${id}" data-tip="${escapeHtml(
            `${r.date} ${r.time || ""} · ${r.type || ""}`
          )}">
                <span class="north-dock-rv-date">
                    <b>${escapeHtml(this._reviewAgoLabel(r.date))}</b>
                    <i>${escapeHtml(String(r.date).slice(5))}</i>
                </span>
                <span class="north-dock-rv-body">
                    <span class="north-dock-rv-meta">${
                      /* 与工作台一致：只给已完成的任务画一枚勾，不做可点方框 ——
                         回顾是"回看"，不是"待办" */
                      isTask && done ? this._taskCheckSvg("north-dock-rv-tick", 12) : ""
                    }<span class="north-dock-rv-type">${escapeHtml(
                      r.type || ""
                    )}</span><span class="north-dock-rv-time">${escapeHtml(
                      r.time || ""
                    )}</span><button class="north-dock-rv-open" type="button" data-review-open="${id}" data-tip="打开原文">打开原文</button></span>
                    <span class="north-dock-rv-text" data-review-text>${escapeHtml(
                      content
                    )}</span>
                    <span class="north-dock-rv-actions">
                        <button class="north-dock-rv-toggle" type="button" data-review-toggle="${id}" aria-expanded="${
                          expanded ? "true" : "false"
                        }">${expanded ? "收起" : "展开全文"}</button>
                    </span>
                </span>
            </div>`;
        })
        .join("");
      return `${head}
            ${this._reviewMixHtml(true, true)}
            <div class="north-dock-rv-list">${rows}</div>
            ${this._buildDockReviewFootprintHtml()}`;
    }

    /* 「回顾足迹」的窄版：一年一行横条。
       年份多了就只画最近 8 根 —— 侧栏是一列窄条，12 根会把面板拉得很长，
       而每根只剩一两个像素的差别也读不出来；省掉的几年在副标题里交代。 */
    _buildDockReviewFootprintHtml() {
      const { years, total, max, first } = this._reviewFootprint(true);
      if (!years.length) return "";
      const shown = years.slice(-8);
      const hidden = years.length - shown.length;
      const curYear = new Date().getFullYear();
      const bars = shown
        .map((y) => {
          const w = Math.max(2, Math.round((y.count / max) * 100));
          return `<div class="north-dock-rv-fp-row${
            y.year === curYear ? " is-cur" : ""
          }" data-tip="${y.year} 年 · ${y.count} 条"><span class="north-dock-rv-fp-year">${
            y.year
          }</span><span class="north-dock-rv-fp-track"><i style="width:${w}%"></i></span><span class="north-dock-rv-fp-num">${
            y.count
          }</span></div>`;
        })
        .join("");
      return `<div class="north-dock-rv-fp">
            <div class="north-dock-rv-fp-head">
                <span class="north-dock-rv-fp-title">回顾足迹</span>
                <span class="north-dock-rv-fp-sub">${
                  hidden > 0 ? `更早还有 ${hidden} 年 · ` : ""
                }共 ${total} 条 · 跨 ${years.length} 年</span>
            </div>
            <div class="north-dock-rv-fp-chart">${bars}</div>
            ${
              first
                ? `<div class="north-dock-rv-fp-foot"><button class="north-dock-rv-fp-first" type="button" data-dock-rv-id="${escapeHtml(
                    first.id || ""
                  )}" data-tip="打开这一条">最早一条 · ${escapeHtml(
                    first.date
                  )}</button></div>`
                : ""
            }
        </div>`;
    }

    /* 侧栏回顾页的交互：只在 box 上挂一次（innerHTML 每次重画，委托在这里不受影响）。
       三种动作：点记录条目 / 点最早期那条 → 跳文档；换一批 → 序号 +1 再重画。 */
    _bindLifeLogDockReview(box, root) {
      if (!box || box._dockReviewBound) return;
      box._dockReviewBound = true;
      box.addEventListener("click", (e) => {
        /* 「展开全文 / 收起」优先拦下：外层条目本身带 data-dock-rv-id，
           不先拦会顺手跳去原文。只改这一条的 DOM，不整页重绘。 */
        const toggle =
          e.target.closest && e.target.closest("[data-review-toggle]");
        if (toggle) {
          e.preventDefault();
          e.stopPropagation();
          this._toggleReviewExpanded(toggle.dataset.reviewToggle);
          this._syncReviewExpandedDom(toggle.dataset.reviewToggle);
          return;
        }
        /* 「打开原文」单独接住，不靠外层条目冒泡 —— 意图更明确，
           以后外层结构再调整也不会把它带丢。 */
        const open =
          e.target.closest && e.target.closest("[data-review-open]");
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          const id = open.dataset.reviewOpen || "";
          if (id) this._gotoCalItem(id);
          return;
        }
        const target = e.target.closest && e.target.closest("[data-dock-rv-act],[data-dock-rv-id]");
        if (!target || !box.contains(target)) return;
        const act = target.dataset.dockRvAct || "";
        if (act === "next") {
          /* 序号与周期 key 一起更新，规则与标签页里那颗「换一批」完全相同
             （见 _reviewPicks 里按周期归零的说明）；两处共用一份状态，
             所以在哪边换的批，另一边看到的都是同一批。 */
          const periodKey = this._reviewPeriod().key;
          this._reviewRound =
            (this._reviewRoundDay === periodKey ? Number(this._reviewRound) || 0 : 0) + 1;
          this._reviewRoundDay = periodKey;
          this._renderLifeLogDockReview(root);
          /* 标签页开着的话顺手同步，免得两边显示不同的一批 */
          this._refreshCalendarTabs();
          return;
        }
        if (act === "settings") {
          this._openSettingsModal("review");
          return;
        }
        const id = target.dataset.dockRvId || "";
        if (id) this._gotoCalItem(id);
      });
      /* 条目是 div[role=button]，补上回车 / 空格的跳转，键盘也能用。 */
      box.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const item = e.target.closest && e.target.closest("[data-review-item]");
        if (!item || !box.contains(item)) return;
        if (e.target.closest("[data-review-toggle],[data-review-open]")) return;
        e.preventDefault();
        const id = item.dataset.dockRvId || "";
        if (id) this._gotoCalItem(id);
      });
    }

    /* 记录数据发生变化后的统一收口：作废缓存，并把 Dock 与已打开的日历标签页重绘一遍。
       调用点都挂在「块属性确实被写入 / 更新」之后，所以这里不需要再判断有没有变化。
       打标走 600ms 防抖，连续敲几行会连着来，因此这里再做一层节流 ——
       只在停手后刷一次，既保证「写完就能看到」，也不至于每敲一下就重查一遍数据库。 */
    _notifyRecordsChanged() {
      this._lifelogDockCache = null;
      this._lifelogDockCacheTime = 0;
      if (this._recordsRefreshTimer) clearTimeout(this._recordsRefreshTimer);
      this._recordsRefreshTimer = setTimeout(() => {
        this._recordsRefreshTimer = null;
        /* Dock 没渲染时内部会直接返回，不会白跑查询 */
        this._refreshLifeLogDockContent(true);
        /* 日历在主区域，和 Dock 是否渲染无关，单独照顾一次 */
        this._refreshCalendarTabs();
      }, 300);
    }

    /* 光标是不是还停在这个段落里 —— 用来判断用户是否还在这行上打字 */
    _isEditingParagraph(p) {
      if (!p || typeof p.contains !== "function") return false;
      const sel =
        typeof window !== "undefined" && window.getSelection ? window.getSelection() : null;
      if (!sel || !sel.anchorNode) return false;
      const node = sel.anchorNode;
      const el = node.nodeType === 1 ? node : node.parentElement;
      return !!(el && p.contains(el));
    }

    /* 光标离开后把挂起的侧栏刷新补上。
       用户还在这一行上打字时先不刷列表：内容会随每次停顿变一遍、跟着刷一遍，
       列表中间又会出现「加载中…」，看起来就是一闪一闪。
       集合里只要还剩光标停着的行就继续等，全部离开了才刷一次。 */
    _flushPendingRefreshes() {
      if (!this._pendingRefreshParas || this._pendingRefreshParas.size === 0) return;
      const pending = Array.from(this._pendingRefreshParas);
      this._pendingRefreshParas.clear();
      let stillEditing = false;
      pending.forEach((p) => {
        if (this._isEditingParagraph(p)) {
          this._pendingRefreshParas.add(p);
          stillEditing = true;
        }
      });
      if (stillEditing) return;
      this._notifyRecordsChanged();
    }

    /* 加载 LifeLog 数据并刷新 Dock 时间轴列表（30 秒缓存） */
    async _refreshLifeLogDockContent(forceRefresh = false) {
      const root = this._lifeLogDockEl;
      if (!root) return;
      const listEl = root.querySelector("#north-lifelog-dock-list");
      if (!listEl) return;
      const now = Date.now();
      if (!forceRefresh && this._lifelogDockCache && this._lifelogDockCacheTime && now - this._lifelogDockCacheTime < 30000) {
        this._renderLifeLogDockList(listEl, this._lifelogDockCache);
        /* 当前停在清单 / 回顾视图时一并重画：两套视图共用一份缓存，不必再查库 */
        if (this._dockActiveView === "list") this._renderLifeLogDockListView();
        if (this._dockActiveView === "review") this._renderLifeLogDockReview(root, true);
        return;
      }
      /* 清除日期筛选并重绘周历条 */
      this._lifelogDockDateFilter = null;
      this._renderLifeLogDockCalendar(root);
      /* 列表已经有内容就先留着，等查询回来直接替换 ——
         中间插一段「加载中…」会闪白，短查询反而更晃眼。 */
      if (!listEl.querySelector(".north-lifelog-timeline-item")) {
        listEl.innerHTML = '<div class="north-lifelog-timeline-empty">加载中…</div>';
      }
      try {
        const records = await this._queryLifeLogDockRecords();
        this._lifelogDockCache = records || [];
        this._lifelogDockCacheTime = Date.now();
        this._renderLifeLogDockList(listEl, this._lifelogDockCache);
        if (this._dockActiveView === "list") this._renderLifeLogDockListView();
        if (this._dockActiveView === "review") this._renderLifeLogDockReview(root, true);
        /* 日历标签页也用这份缓存，顺手把它一起重绘（上面刚赋值，不会重复查询）。
           数据源选「创建的文档」时，日历会去查文档那份数据，这里同样不白跑。 */
        this._refreshCalendarTabs();
      } catch (e) {
        console.warn(`${NAME}：Dock 数据加载失败`, e);
        listEl.innerHTML = '<div class="north-lifelog-timeline-empty">加载失败，请重试</div>';
      }
    }

    /* 查询当前前缀的打标记录（上限 CAL_RECORDS_LIMIT 条，足够覆盖全部历史）
       前缀已在 normAttrPrefix 中白名单过滤，仅含小写字母、数字与连字符。 */
    async _queryLifeLogDockRecords() {
      const records = [];
      try {
        const aDate = this._attr("date");
        const aTime = this._attr("time");
        const aType = this._attr("type");
        const aContent = this._attr("content");
        /* 完成状态用 LEFT JOIN：绝大多数记录还没有这个属性，
           用 INNER JOIN 会把它们整批筛掉。 */
        const aDone = this._attr(TASK_DONE_KEY);
        /* rb 是记录所在的那篇**文档**（记录都住在当天的日记文档里）。
           只多读 content 与 ial 两列：content 当文档标题、ial 里抠文档图标，
           表格视图的「日期带」要用图标颜色上色（icon 取色走 _iconColorOf）。
           LEFT JOIN 是必须的 —— 万一某条记录的 root_id 不指向文档也不会漏掉记录。 */
        const sql = `SELECT b.id, b.content, b.root_id,
                            rb.content AS tt_doc,
                            rb.ial AS tt_ial,
                            a1.value AS tt_date,
                            a2.value AS tt_time,
                            a3.value AS tt_type,
                            a4.value AS tt_content,
                            a5.value AS tt_done
                     FROM blocks b
                     INNER JOIN attributes a1 ON b.id = a1.block_id AND a1.name = '${aDate}'
                     INNER JOIN attributes a2 ON b.id = a2.block_id AND a2.name = '${aTime}'
                     INNER JOIN attributes a3 ON b.id = a3.block_id AND a3.name = '${aType}'
                     INNER JOIN attributes a4 ON b.id = a4.block_id AND a4.name = '${aContent}'
                     LEFT JOIN attributes a5 ON b.id = a5.block_id AND a5.name = '${aDone}'
                     LEFT JOIN blocks rb ON rb.id = b.root_id
                     WHERE b.type = 'p'
                     ORDER BY a1.value DESC, a2.value DESC, b.id
                     LIMIT ${CAL_RECORDS_LIMIT}`;
        const resp = await this._request("/api/query/sql", { stmt: sql });
        if (resp.code !== 0 || !Array.isArray(resp.data)) return records;
        for (const row of resp.data) {
          /* 文档图标在 ial 里：icon="1f4d5"（内置 emoji 码位）或 icon="material/xx.svg" */
          const im = String(row.tt_ial || "").match(/icon="([^"]+)"/);
          records.push({
            id: `lifelog_dock_${row.id}`,
            content: (row.tt_content || row.content || "").trim(),
            date: (row.tt_date || "").trim().replace(/\//g, "-"),
            time: (row.tt_time || "").trim(),
            type: (row.tt_type || "").trim(),
            /* 完成状态：只有明确写成 "1" 才算完成 */
            done: String(row.tt_done || "").trim() === "1",
            /* 刻意不叫 icon / color：那两个字段表示「记录自己的」图标与颜色，
               _iconHint() 与 _calRecordColor() 都会读它们；这里装的是「记录所在文档的」，
               混用会让每条记录的悬停气泡都多出一个文档表情、还会把记录的类型色顶掉。
               表格视图的日期带只认 docColor，其它视图不受影响。 */
            docIcon: im ? im[1] : "",
            docTitle: String(row.tt_doc || "").trim(),
            docColor: "",
          });
        }
        /* 文档图标颜色要读像素，异步。同一批里重复的图标只算一次（_iconColorOf 内部还有缓存） */
        const icons = Array.from(
          new Set(records.map((r) => r.docIcon).filter(Boolean))
        );
        await Promise.all(icons.map((ic) => this._iconColorOf(ic)));
        records.forEach((r) => {
          r.docColor = r.docIcon ? this._calIconColors.get(r.docIcon) || "" : "";
        });
      } catch (e) {
        console.warn(`${NAME}：Dock 查询失败`, e);
      }
      return records;
    }

    /* ============================================================
     * 日历区：折叠态为本周周历条，展开态为整月月历
     * ============================================================ */

    /* 日历日期键：YYYY-MM-DD */
    _calKey(d) {
      return (
        d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0")
      );
    }

    /* 一周的起始列：0 为周日、1 为周一。
       配置里 weekStart 为 0 时按周日起，其余情况沿用周一开头，
       这样折叠态周历条与展开态月历的首列始终一致。 */
    _calWeekStart() {
      return Number(this.data && this.data.weekStart) === 0 ? 0 : 1;
    }

    /* 星期表头文字，索引与 grid 首列对应 */
    _calWeekNames(ws) {
      return ws === 1
        ? ["一", "二", "三", "四", "五", "六", "日"]
        : ["日", "一", "二", "三", "四", "五", "六"];
    }

    /* 农历换算：返回 { year, month, day, isLeap }，超出可算范围返回 null。
       算法与轻语 getLunarDate 一致，共用上方 LUNAR_DATA 压缩表。 */
    _getLifelogLunarDate(date) {
      const y = date.getFullYear();
      if (y < LUNAR_MIN_YEAR || y > LUNAR_MAX_YEAR) return null;
      const yearDays = (year) => {
        let sum = 348;
        for (let i = 0x8000; i > 0x8; i >>= 1) {
          sum += LUNAR_DATA[year - 1900] & i ? 1 : 0;
        }
        const leap = LUNAR_DATA[year - 1900] & 0xf;
        return sum + (leap ? (LUNAR_DATA[year - 1900] & 0x10000 ? 30 : 29) : 0);
      };
      const leapMonthOfYear = (year) => LUNAR_DATA[year - 1900] & 0xf;
      const monthDays = (year, month) => (LUNAR_DATA[year - 1900] & (0x10000 >> month) ? 30 : 29);
      const baseDate = new Date(LUNAR_MIN_YEAR, 0, 31);
      let offset = Math.floor((date - baseDate) / 86400000);
      let lunarYear = LUNAR_MIN_YEAR;
      let daysInYear = 0;
      for (let i = LUNAR_MIN_YEAR; i < LUNAR_MAX_YEAR && offset > 0; i++) {
        daysInYear = yearDays(i);
        offset -= daysInYear;
        lunarYear++;
      }
      if (offset < 0) {
        offset += daysInYear;
        lunarYear--;
      }
      const leapMonth = leapMonthOfYear(lunarYear);
      let isLeap = false;
      let lunarMonth = 1;
      let daysInMonth = 0;
      let i = 1;
      for (i = 1; i < 13 && offset > 0; i++) {
        if (leapMonth > 0 && i === leapMonth + 1 && !isLeap) {
          i--;
          isLeap = true;
          daysInMonth = LUNAR_DATA[lunarYear - 1900] & 0x10000 ? 30 : 29;
        } else {
          daysInMonth = monthDays(lunarYear, i);
        }
        offset -= daysInMonth;
        if (!isLeap) lunarMonth++;
        else isLeap = false;
      }
      if (offset === 0 && leapMonth > 0 && i === leapMonth + 1) {
        if (isLeap) {
          isLeap = false;
        } else {
          isLeap = true;
          lunarMonth--;
        }
      }
      if (offset < 0) {
        offset += daysInMonth;
        lunarMonth--;
      }
      return { year: lunarYear, month: lunarMonth, day: offset + 1, isLeap: isLeap };
    }

    /* 农历月名格式化，闰月前缀「闰」 */
    _formatLifelogLunarMonth(month, isLeap) {
      const name = LUNAR_MONTH_NAMES[month - 1];
      if (!name) return "";
      return (isLeap ? "闰" : "") + name + "月";
    }

    /* 某年第 n 个节气（0 为小寒）落在公历几号。
       采用常用的近似算法：以 1900-01-06 02:05 为基准叠加回归年长度与节气偏移，
       在 1900-2049 区间内与常见历书结果一致，个别年份可能有一日误差。 */
    _solarTermDay(year, n) {
      const base = Date.UTC(1900, 0, 6, 2, 5);
      const ms = 31556925974.7 * (year - 1900) + SOLAR_TERM_INFO[n] * 60000;
      return new Date(base + ms).getUTCDate();
    }

    /* 当天是否为某个节气，是则返回节气名，否则返回空串 */
    _getSolarTermName(date) {
      const y = date.getFullYear();
      if (y < LUNAR_MIN_YEAR || y > LUNAR_MAX_YEAR) return "";
      const m = date.getMonth();
      const d = date.getDate();
      const a = m * 2;
      if (this._solarTermDay(y, a) === d) return SOLAR_TERM_NAMES[a];
      const b = a + 1;
      if (this._solarTermDay(y, b) === d) return SOLAR_TERM_NAMES[b];
      return "";
    }

    /* 日历格副文本，优先级：公历节日 > 农历节日 > 节气 > 农历月首 > 农历日。
       festival 为 true 时在月历中用强调色显示，
       折叠态周历条不使用本方法，仍只显示公历节日，保持原有观感。 */
    /* 日历格副标题。
       返回 { text, festival, kind }：
       festival 供 Dock 月历判红字（沿用旧字段），
       kind 供日历标签页细分颜色：holiday 节日 / term 节气 / lunar-month 农历月首 / lunar 农历日。 */
    _getLifelogCalendarSubtext(date) {
      const solarHoliday = SOLAR_HOLIDAYS[date.getMonth() + 1 + "-" + date.getDate()] || "";
      if (solarHoliday) return { text: solarHoliday, festival: true, kind: "holiday" };
      const lunar = this._getLifelogLunarDate(date);
      if (lunar) {
        const lunarHoliday = LUNAR_HOLIDAYS[lunar.month + "-" + lunar.day] || "";
        if (lunarHoliday) return { text: lunarHoliday, festival: true, kind: "holiday" };
      }
      const term = this._getSolarTermName(date);
      if (term) return { text: term, festival: true, kind: "term" };
      if (lunar) {
        if (lunar.day === 1) {
          return {
            text: this._formatLifelogLunarMonth(lunar.month, lunar.isLeap),
            festival: true,
            kind: "lunar-month",
          };
        }
        return { text: LUNAR_DAY_NAMES[lunar.day - 1] || "", festival: false, kind: "lunar" };
      }
      return { text: "", festival: false, kind: "" };
    }

    /* ISO 周序号：周一为一周之始，含当年第一个周四的那一周记为第 1 周。
       与日历软件、ISO 8601 的周编号口径一致。 */
    _calWeekNumber(date) {
      const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      const day = d.getDay() === 0 ? 7 : d.getDay();
      d.setDate(d.getDate() + 4 - day);
      const yearStart = new Date(d.getFullYear(), 0, 1);
      return Math.floor(Math.round((d - yearStart) / 86400000) / 7) + 1;
    }

    /* 日历当前的数据源（设置里选的） */
    _calSource() {
      return normCalSource(this.data && this.data.calendarSource);
    }

    /* 记录的量词。数据源换成「创建的文档」之后，再说「条记录」就不对了 */
    _calUnit() {
      return this._calSource() === "docs" ? "篇文档" : "条记录";
    }

    /* 时间轴视图的三个显示开关，一律默认开启（关掉才回到素色原样）：
       - calTextColor：记录文字按类型色着色（关 = 标题用正文色、时间用三级文字色）
       - calShowType：标题写成「类型 | 内容」（关 = 只显示内容）
       - calShowIcon：时间前面挂一枚表针图标
       三个都只作用于周 / 三日 / 日这三个共用结构的视图，月视图与当天详情列表不受影响。 */
    _calTextColor() {
      return !!(this.data && this.data.calTextColor);
    }
    _calShowType() {
      return !!(this.data && this.data.calShowType);
    }
    _calShowIcon() {
      return !!(this.data && this.data.calShowIcon);
    }

    /* 日历当前数据源的那份数组。
       **所有视图都从这里取数**，所以换数据源时视图层一行都不用改。 */
    _calSourceRecords() {
      return (this._calSource() === "docs" ? this._calDocsCache : this._lifelogDockCache) || [];
    }

    /* 把 [{date, ...}] 按日期分桶 */
    _groupByDate(list) {
      const byDate = {};
      (list || []).forEach((r) => {
        if (!r || !r.date) return;
        if (!byDate[r.date]) byDate[r.date] = [];
        byDate[r.date].push(r);
      });
      return byDate;
    }

    /* **Dock 那套日历专用**：永远只看 LifeLog 记录。
       设置里的「日历数据源」只作用于日历标签页 —— 这里要是也跟着变，
       Dock 会出现「月历显示文档、下面的记录列表显示记录」这种自相矛盾的状态。 */
    _calRecordsByDate() {
      return this._groupByDate(this._lifelogDockCache);
    }

    /* 日历标签页里真正参与展示的记录：按工具栏选中的类型筛过。
       筛选为空表示「全部类型」—— 这也是默认值，此时原样返回，不做任何过滤。 */
    _calTabFilteredRecords() {
      const all = this._calSourceRecords() || [];
      const picked = this._calTabTypeFilter;
      const hasTypeFilter = !!(picked && picked.size);
      /* 任务开关只在「真配了任务类型 + 数据源是记录」时才算数：
         否则开关残留成 true 会把整屏筛成空的（比如刚把最后一个任务类型取消掉）。 */
      const taskOnly =
        !!this._calTabTaskOnly &&
        this._taskTypes().length > 0 &&
        this._calSource() !== "docs";
      /* 「只看任务」与类型筛选是**与**关系：先按任务收窄，再按勾选的类型收窄。
         两个条件都空时直接返回原数组（不复制），保持旧路径的开销。 */
      if (!hasTypeFilter && !taskOnly) return all;
      return all.filter((r) => {
        if (!r) return false;
        if (taskOnly && !this._isTaskRecord(r)) return false;
        if (hasTypeFilter && !picked.has(((r && r.type) || "").trim())) return false;
        return true;
      });
    }

    /* 筛选面板里能选的类型：取日历数据里**实际出现过**的类型，带各自配色。
       只列出现过的 —— 选一个一条记录都没有的类型没有意义。
       数据还没加载完时退回配置里的全部类型，免得面板空着。 */
    _calTabTypeOptions(records) {
      const count = new Map();
      /* 默认用当前「日历数据源」的记录；指标视图会把它自己那份记录传进来 ——
         指标固定读记录（不看数据源设置），筛选项也得跟着同一份数据，否则出现
         「筛选项里有、指标上却筛不出」的错位 */
      (Array.isArray(records) ? records : this._calSourceRecords() || []).forEach((r) => {
        const t = ((r && r.type) || "").trim();
        if (t) count.set(t, (count.get(t) || 0) + 1);
      });
      let names = Array.from(count.keys()).sort();
      if (!names.length) names = this._dockPickTypes();
      return names.map((name) => ({
        name,
        color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
      }));
    }

    /* 筛选按钮上的文案：没筛就是「全部类型」，只筛一个就直接显示类型名 */
    _calTabFilterLabel() {
      const picked = this._calTabTypeFilter;
      if (!picked || picked.size === 0) return "全部类型";
      if (picked.size === 1) return Array.from(picked)[0];
      return `${picked.size} 个类型`;
    }

    /* ===================== 任务类型 ===================== */

    /* 声明成「任务」的类型名单（设置里挑的，存 settings.taskTypes） */
    _taskTypes() {
      /* 月视图一屏要判 126 格 × 最多 5 条，逐条归一化会白造一堆数组；
         按「数组身份」缓存一份就够 —— 设置里一改就换新数组，缓存自然失效。 */
      const src = this.data && this.data.taskTypes;
      const cache = this._taskTypeCache;
      if (cache && cache.src === src) return cache.list;
      const list = normTaskTypes(src);
      this._taskTypeCache = { src, list };
      return list;
    }

    /* 这条记录算不算任务：只看它所属的类型有没有被声明成任务。
       数据源是「创建的文档」时一律不算 —— 文档没有类型这回事，
       与其按标题瞎猜，不如老实返回 false，免得任务卡长在文档上。 */
    _isTaskRecord(r) {
      if (!r) return false;
      if (this._calSource() === "docs") return false;
      const name = String(r.type == null ? "" : r.type).trim();
      if (!name) return false;
      return this._taskTypes().indexOf(name) >= 0;
    }

    /* 任务框左侧那枚复选框 —— **圆角方形**，不是圆形（圆框是「单选框」的语义，
       在日历里还容易被误读成「时间点」）。三档形态：
         boxed=false        只画一条圆头勾（顶栏按钮 / 设置芯片这类窄位置用）
         boxed=true, done=false  空心方框：描边跟着类型色，里面留白（默认态）
         boxed=true, done=true   完成态：方框填类型色、勾反白，标题由 CSS 划掉
        描边 / 填充一律 currentColor + 各自的透明度，颜色交给 CSS 决定，
        所以浅类型色（默认灰）在深色主题下也不会消失。

        未完成态 = 「一块比卡片深一档的色块」，**没有描边**：
          · 填充 10% 类型色 —— 注意它**叠在**任务卡 12% 的底上，
            合成后约 21%，只比卡片深 9 个百分点：看着像同一块底色里
            凹下去的一格，而不是贴上去的外框；
            再往上加（试过 20% → 合成约 30%）就成了「一块明显更蓝的砖」，
            正是用户说的「颜色还是太重」；
          · 完全去掉描边：描边是「边框太重 / 跟背景不搭」的唯一来源。
            形状靠这块比底色深一点的圆角方块自己表达，边缘由填充的自然
            渐变收口，深浅主题、任意类型色都不会出现一条突兀的深色线。
          之前是 10% 填充 + 42% 描边，描边远重于填充，所以读起来是「框」
          而不是「块」，也正是用户说的「边框颜色重、没跟背景融合」。
        rx=5.4 / 24 换算到 16px 约 3.6px —— **必须还是个方框**：
        圆角一大就会被读成圆形复选框（那是单选框 / 时间点的语义），
        留一点点圆只是让转角不扎眼，不是为了"圆"。

        完成态 = **只剩一枚勾，方框整个消失**（对齐参考图）：
        底色里那格凹槽填平了，只剩类型色的一笔勾 + 变灰的标题。
        勾的浓度交给 CSS（.north-caltab-taskicon.is-done 的 opacity），
        这里只负责把笔画画粗一点、端点磨圆，让它在淡底上还看得清。 */
    _taskCheckSvg(cls, size, boxed, done) {
      const s = size || 11;
      if (!boxed) {
        return `<svg class="${cls}" viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><path d="M7.2 12.3l3.3 3.3 6.4-6.8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"></path></svg>`;
      }
      if (done) {
        return `<svg class="${cls} is-done" viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><path d="M5.6 12.7l4 4.1 8.8-9.5" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>`;
      }
      return `<svg class="${cls}" viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><rect x="1.4" y="1.4" width="21.2" height="21.2" rx="5.4" fill="currentColor" fill-opacity="0.1"></rect></svg>`;
    }

    /* 任务完成后挂在标题后面那枚「已完成」小胶囊（参考 pinch 的做法）。
       单独一个元素、不靠 CSS ::after，原因是划掉的效果：
       text-decoration 会往子元素传播且无法在子元素上撤销，
       用伪元素写「已完成」会被父级的删除线一起划掉，看着像没完成。
       所以文字和徽标必须是两个兄弟节点，删除线只落在文字上。
       颜色跟任务卡同源：类型色淡底 + 类型色偏淡的字，
       深浅主题都不用另写分支。 */
    _taskDoneBadge() {
      return `<span class="north-caltab-donebadge">已完成</span>`;
    }

    /* 日历标签页用：按设置里的数据源归组，再过一遍类型筛选。
       两种数据源的记录是同构的（date / time / type / content），所以不用分支。 */
    _calTabRecordsByDate() {
      return this._groupByDate(this._calTabFilteredRecords());
    }

    /* 日期格悬浮提示：完整日期 + 星期 + 当天条数。
       unit 省略时按「条记录」算（Dock 那套月历走默认值，它只有记录这一种数据）；
       两种量词都固定是「X记录 / X文档」两字后缀，空态直接切掉首字即可。 */
    _calDayTitle(d, count, unit) {
      const wd = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
      const label = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${wd}`;
      const u = unit || "条记录";
      return count > 0 ? `${label} · ${count} ${u}` : `${label} · 暂无${u.slice(1)}`;
    }

    /* ============================================================
     * 时间轴视图（周 / 三日）
     * 左时间刻度 + N 天列，记录按时间比例摆成块。
     * 与月视图共用同一份数据、同一套配色（左侧短色条 + 14% 同色淡底），
     * 差别只在「一行一条胶囊」换成「按时间比例摆的块」。
     * 周与三日只有「列数 / 起点」不同，排版与尺寸全是同一份实现。
     * ============================================================ */

    /* 把任意数值夹到最近的一档上（_tlBaseH / _setTlBaseH 共用这一处判定） */
    _tlBaseHFrom(px) {
      const v = Number(px);
      if (!isFinite(v) || v <= 0) return TL_HOUR_DEFAULT;
      let best = TL_HOUR_STEPS[0];
      for (const s of TL_HOUR_STEPS) {
        if (Math.abs(s - v) < Math.abs(best - v)) best = s;
      }
      return best;
    }

    /* 当前「每小时基础高度」（px）。时间轴的缩放基准就这一个来源：
       刻度、小时线、事件块、滚动定位全都读它，缩放后不会各走各的。
       取值一律走档位清单 —— Ctrl+滚轮 与设置里那个下拉共用同一份清单，
       所以滑轮滚过之后，设置里显示的一定是同一个数。
       数据坏了 / 首次运行 → 回落到默认 40px。 */
    _tlBaseH() {
      return this._tlBaseHFrom(this.data && this.data.tlHourH);
    }

    /* 设一个档位内的新基准高度，落盘并返回最终生效值。 */
    _setTlBaseH(px) {
      const next = this._tlBaseHFrom(px);
      if (this.data.tlHourH !== next) {
        this.data.tlHourH = next;
        this._persist("保存时间轴小时高");
      }
      return next;
    }

    /* 从记录的 time 文本里取时间区间，单位是「当天第几分钟」。
       我们的记录基本都是时间点（08:30 类型：内容），所以多半只有 start；
       万一有人把 time 手改成 08:30 - 09:30 这种区间，也一并接住。
       取不到合法时间返回 null —— 这类记录在周视图里不显示，月视图仍然看得到。 */
    _parseTimeRange(str) {
      const hits = String(str == null ? "" : str).match(/(\d{1,2}):(\d{2})/g);
      if (!hits || !hits.length) return null;
      const toMin = (s) => {
        const p = String(s).split(":");
        const h = Number(p[0]);
        const mi = Number(p[1]);
        if (!(h >= 0 && h <= 23) || !(mi >= 0 && mi <= 59)) return null;
        return h * 60 + mi;
      };
      const start = toMin(hits[0]);
      if (start === null) return null;
      const end = hits.length > 1 ? toMin(hits[1]) : null;
      /* 结束不晚于开始（时间写反 / 同一分钟）时当作没有结束时间，
         交给「接下一条」的兜底逻辑处理 */
      return { start, end: end === null || end <= start ? null : end };
    }

    /* 分钟数 → HH:MM */
    _fmtMin(min) {
      return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
    }

    /* 锚点所在那一周的起点日期（按用户配置的每周起始日）。
       偏移算法与 _buildCalendarMonthHtml 里的 lead 完全一致，
       所以周视图的第一列和月视图的第一列永远是同一天。 */
    _calTabWeekStartDate(anchor) {
      const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
      const ws = this._calWeekStart();
      const lead = ws === 1 ? (d.getDay() === 0 ? 6 : d.getDay() - 1) : d.getDay();
      d.setDate(d.getDate() - lead);
      return d;
    }

    /* 月视图当前停在的月份。
       与 _calTabAnchor（焦点日）**分开存**是刻意的：在月视图里滚动只是「翻看」，
       不该把周 / 三日 / 日视图的焦点日一起带走，反过来时间轴视图翻页也不该改变
       月视图停在哪儿。两者混用一个状态时踩过坑 —— 滚完月视图再点「周」，
       显示的不是本周（锚点被月视图改成了别的月份的 1 号）。
       没设过时退回焦点日，所以从时间轴视图切回月视图，月份跟得上。 */
    _calMonthAnchor() {
      if (this._calTabMonth instanceof Date) return this._calTabMonth;
      return this._calTabAnchor instanceof Date ? this._calTabAnchor : new Date();
    }

    /* 固定 6 行 42 格的整月底座，月历标签页与图谱日期筛选共用。
       每格带上是否本月、是否周末以及农历 / 节气 / 节日副文本，
       周首对齐 _calWeekStart()，和 Dock 月历、星期表头始终是同一口径。 */
    _calMonthGrid(anchorDate) {
      const anchor = anchorDate instanceof Date ? anchorDate : new Date();
      const year = anchor.getFullYear();
      const month = anchor.getMonth();
      const weekStart = this._calWeekStart();
      const first = new Date(year, month, 1);
      const lead =
        weekStart === 1
          ? first.getDay() === 0
            ? 6
            : first.getDay() - 1
          : first.getDay();
      const start = new Date(year, month, 1 - lead);
      const days = [];
      for (let i = 0; i < 42; i += 1) {
        const date = new Date(
          start.getFullYear(),
          start.getMonth(),
          start.getDate() + i
        );
        days.push({
          date,
          key: this._calKey(date),
          inMonth:
            date.getFullYear() === year && date.getMonth() === month,
          weekend: date.getDay() === 0 || date.getDay() === 6,
          sub: this._getLifelogCalendarSubtext(date),
        });
      }
      return { year, month, weekStart, days };
    }

    /* ============================================================
     * 图谱视图（按类型展开的思维导图）
     * ------------------------------------------------------------
     * 中心 = 当前月，第一圈 = 类型分组，第二圈 = 类型，第三圈 = 记录。
     * 这是「按类型看这个月」的另一种排法：月历回答「哪天做了什么」，
     * 图谱回答「这个月的心思都落在哪几类事上」。所以：
     *   · 数据与月 / 表格视图完全同源（数据源 + 类型筛选 + 月份锚点），
     *     不另算一套，切过来不会换口径；
     *   · 节点大小 / 连线粗细 = 记录条数，颜色 = 类型色；
     *   · 记录层默认收起 —— 一个月几百条，全铺出来就不是导图是毛线团了。
     *     点类型节点展开它自己的记录，再点收起；展开状态按类型名记在
     *     实例上，切筛选 / 重绘后原样恢复。
     * 未配置分组的类型统一挂到「未分组」，不会因为没有分组就从图上消失。
     * ============================================================ */

    /* 图谱自定义筛选的状态：老实例 / 测试假对象没有初始化时补成默认值，
       字段类型不对也顺手纠正，后面所有读取都走这一处。 */
    _calMapCustom() {
      if (!this._calTabMapCustom || typeof this._calTabMapCustom !== "object") {
        this._calTabMapCustom = Object.assign({}, CAL_MAP_CUSTOM_DEFAULT);
      }
      const c = this._calTabMapCustom;
      ["kw", "period", "status", "rangeFrom", "rangeTo"].forEach((k) => {
        if (typeof c[k] !== "string") c[k] = "";
      });
      return c;
    }

    /* 清空自定义筛选的全部条件（不影响日期 / 类型 / 任务那几个快捷筛选）。 */
    _resetCalMapCustom() {
      this._calTabMapCustom = Object.assign({}, CAL_MAP_CUSTOM_DEFAULT);
      this._calTabMapKwFocus = false;
      if (this._calTabMapKwTimer) {
        clearTimeout(this._calTabMapKwTimer);
        this._calTabMapKwTimer = null;
      }
    }

    /* 当前图谱要展示的一个月：从月首到月末，按 _calMonthAnchor() 走。
       返回 { year, month, from, to, label }，from / to 是本地时间边界。 */
    _calMapWindow() {
      const anchor = this._calMonthAnchor();
      const year = anchor.getFullYear();
      const month = anchor.getMonth();
      return {
        year,
        month,
        from: new Date(year, month, 1),
        to: new Date(year, month + 1, 1),
        label: `${year}年${month + 1}月`,
      };
    }

    /* 图谱筛选里正在挑的年份；0 表示年月选择器没展开。 */
    _calMapPickYear() {
      const year = Number(this._calTabMapMonthPick);
      if (!Number.isInteger(year) || year < 1900 || year > 2099) return 0;
      return year;
    }

    /* 切换图谱正在查看的月份。月份就是图谱的窗口本身：
       换月后旧的单日选择与月内自定义区间一起失效，类型 / 关键词 / 时段 /
       任务状态这些跨月条件继续保留；同时展开新月份最近一个匹配日。 */
    _calMapGoMonth(year, month) {
      const y = Number(year);
      const m = Number(month);
      if (!Number.isInteger(y) || !Number.isInteger(m) || m < 0 || m > 11) {
        return false;
      }
      const base = this._calMonthAnchor();
      const changed =
        base.getFullYear() !== y || base.getMonth() !== m;
      this._calTabMonth = new Date(y, m, 1);
      this._calTabMapMonthPick = 0;
      if (!changed) return false;
      this._calTabMapDateKey = "";
      const custom = this._calMapCustom();
      custom.rangeFrom = "";
      custom.rangeTo = "";
      this._calMapRevealLatestDay();
      return true;
    }

    /* 日期 / 自定义区间共用的月份栏：上个月、可点的年月、下个月、回本月。
       「本月」只在看的不是当前月时出现，平时不占视线。 */
    _calMapMonthBarHtml(win, active) {
      const pickerOpen = !!active && !!this._calMapPickYear();
      const now = new Date();
      const isThisMonth =
        win.year === now.getFullYear() && win.month === now.getMonth();
      const leftIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
      const rightIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
      const chevIcon =
        '<svg class="north-caltab-map-monthchev" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
      return `<div class="north-caltab-map-monthbar">
          <button class="north-caltab-map-monthnav" type="button" data-caltab-map-month="-1" aria-label="上个月" data-tip="上个月">${leftIcon}</button>
          <button class="north-caltab-map-monthlabel${
            pickerOpen ? " open" : ""
          }" type="button" data-caltab-map-monthpick aria-haspopup="dialog" aria-expanded="${pickerOpen}" data-tip="切换年份和月份">
              <span class="north-caltab-map-monthlabeltext">${win.year}年${
        win.month + 1
      }月</span>${chevIcon}
          </button>
          <button class="north-caltab-map-monthnav" type="button" data-caltab-map-month="1" aria-label="下个月" data-tip="下个月">${rightIcon}</button>
          ${
            isThisMonth
              ? ""
              : '<button class="north-caltab-map-monthtoday" type="button" data-caltab-map-month="today" data-tip="回到当前月份">本月</button>'
          }
      </div>`;
    }

    /* 年月选择器：年份可逐年翻，12 个月点一下直接切换图谱月份。
       范围收在 1900–2099，既覆盖现有农历数据，也避免误翻到离谱年份。 */
    _calMapMonthPickerHtml() {
      const year = this._calMapPickYear();
      if (!year) return "";
      const minYear = 1900;
      const maxYear = 2099;
      const leftIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
      const rightIcon =
        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
      const current = this._calMapWindow();
      const monthCells = Array.from({ length: 12 }, (_, index) => {
        const on = current.year === year && current.month === index;
        return `<button class="north-caltab-map-pickmonth${
          on ? " on" : ""
        }" type="button" data-caltab-map-pickmonth="${index}" aria-pressed="${on}">${
          index + 1
        }月</button>`;
      }).join("");
      return `<div class="north-caltab-map-monthpicker" role="dialog" aria-label="选择年份与月份">
          <div class="north-caltab-map-yearbar">
              <button class="north-caltab-map-yearnav" type="button" data-caltab-map-pickyear="-1" aria-label="上一年" data-tip="上一年"${
                year <= minYear ? " disabled" : ""
              }>${leftIcon}</button>
              <span class="north-caltab-map-yearlabel">${year}年</span>
              <button class="north-caltab-map-yearnav" type="button" data-caltab-map-pickyear="1" aria-label="下一年" data-tip="下一年"${
                year >= maxYear ? " disabled" : ""
              }>${rightIcon}</button>
          </div>
          <div class="north-caltab-map-monthpickgrid">${monthCells}</div>
          <div class="north-caltab-map-pickerhint">切年份后点月份，图谱与日历会一起切换。</div>
      </div>`;
    }

    /* 这个月的记录。图谱自己的日期筛选、类型筛选可以按需跳过，
       用来给筛选条计算各选项的条数（否则筛完只剩当前选项，没法换）。 */
    _calMapRecords(opts) {
      const o = opts || {};
      const win =
        o.anchor instanceof Date
          ? { year: o.anchor.getFullYear(), month: o.anchor.getMonth() }
          : this._calMapWindow();
      const head = `${win.year}-${pad2(win.month + 1)}`;
      const includeDate = o.includeDate !== false;
      const includeType = o.includeType !== false;
      const includeTask = o.includeTask !== false;
      const includeCustom = o.includeCustom !== false;
      const includeRange = includeCustom && o.includeRange !== false;
      const datePick = includeDate ? this._calTabMapDateKey || "" : "";
      const picked =
        this._calTabTypeFilter instanceof Set ? this._calTabTypeFilter : new Set();
      /* 自定义筛选：关键词、时段、任务状态、月内日期区间。
         统计各筛选项条数时可以单独跳过日期区间（includeRange:false），
         否则选完区间后其它日期全变成 0 条。 */
      const custom = includeCustom ? this._calMapCustom() : null;
      const kw = custom ? String(custom.kw || "").trim().toLowerCase() : "";
      const periodKey = custom ? String(custom.period || "") : "";
      const period = periodKey
        ? CAL_MAP_PERIODS.find((p) => p.value === periodKey) || null
        : null;
      const wantTaskInfo =
        includeTask &&
        (!!this._calTabTaskOnly || !!(custom && custom.status));
      const taskTypesOn = wantTaskInfo
        ? this._taskTypes().length > 0 && this._calSource() !== "docs"
        : false;
      const taskOnly =
        !!this._calTabTaskOnly &&
        taskTypesOn;
      const statusKey =
        custom && includeTask && taskTypesOn ? String(custom.status || "") : "";
      let rangeFrom = includeRange ? String(custom.rangeFrom || "") : "";
      let rangeTo = includeRange ? String(custom.rangeTo || "") : "";
      if (rangeFrom.slice(0, 7) !== head) rangeFrom = "";
      if (rangeTo.slice(0, 7) !== head) rangeTo = "";
      return (this._calSourceRecords() || []).filter((r) => {
        if (!r || typeof r.date !== "string") return false;
        if (r.date.slice(0, 7) !== head) return false;
        if (datePick && r.date !== datePick) return false;
        if (taskOnly && !this._isTaskRecord(r)) return false;
        if (includeType && picked.size) {
          const type = String(r.type == null ? "" : r.type).trim();
          if (!picked.has(type)) return false;
        }
        if (includeCustom) {
          if (
            kw &&
            String(r.content == null ? "" : r.content)
              .toLowerCase()
              .indexOf(kw) < 0
          ) {
            return false;
          }
          if (period) {
            const tr = this._parseTimeRange(r.time);
            if (!tr) return false;
            if (tr.start < period.from || tr.start >= period.to) return false;
          }
          if (
            statusKey === "done" &&
            !(this._isTaskRecord(r) && r.done)
          ) {
            return false;
          }
          if (
            statusKey === "todo" &&
            !(this._isTaskRecord(r) && !r.done)
          ) {
            return false;
          }
          if (rangeFrom && r.date < rangeFrom) return false;
          if (rangeTo && r.date > rangeTo) return false;
        }
        return true;
      });
    }

    /* 类型名 → 它所属的分组名。分组按 typeGroups 的配置顺序找；
       一个类型可能被配在多个组里（用户手滑），取第一个，与 _colorOf 同口径。
       找不到（记录里的类型后来被删了 / 改名了）归到「未分组」。 */
    _calMapGroupOf(type) {
      const name = String(type == null ? "" : type).trim();
      if (name) {
        for (const g of this.data.typeGroups || []) {
          if ((g.items || []).some((i) => i && i.name === name)) {
            return String(g.name == null ? "" : g.name).trim() || "未分组";
          }
        }
      }
      return "未分组";
    }

    /* 筛选后把最近一个仍有记录的日期展开，避免整屏只剩一排收起节点。 */
    _calMapRevealLatestDay() {
      const days = this._calMapTree();
      if (!days.length) return;
      if (!(this._calTabMapExpanded instanceof Set)) {
        this._calTabMapExpanded = new Set();
      }
      this._calTabMapExpanded.add("day:" + days[0].key);
    }

    /* 类型节点的展开键：同一种类型出现在不同日期时，各自展开、互不牵连。 */
    _calMapTypeKey(dateKey, groupName, typeName) {
      return (
        "type:" +
        encodeURIComponent(dateKey) +
        ":" +
        encodeURIComponent(groupName) +
        ":" +
        encodeURIComponent(typeName)
      );
    }

    /* 把记录聚成「日期 → 分组 → 类型」。日期是最上面一层，
       所以一个月里哪几天有记录、每天落在哪些事上，一眼就能看出来。
       返回按日期倒序排列的数组；每个日期带：
         key / day / weekday / count / minutes / groups / types
       groups 里的类型带 count / minutes / records；当分组只有一个同名类型
       （固定 → 固定、工作 → 工作）时标记 collapsed，渲染时省掉重复的一层。
       minutes 与统计 / 表格同一口径：直接复用 _statsTypeDurations。 */
    _calMapTree() {
      const records = this._calMapRecords();
      const byDate = new Map();
      records.forEach((r) => {
        if (!byDate.has(r.date)) byDate.set(r.date, []);
        byDate.get(r.date).push(r);
      });
      const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const minuteOf = (r) => {
        const m = String((r && r.time) || "").match(/^(\d{1,2}):(\d{2})/);
        return m ? Number(m[1]) * 60 + Number(m[2]) : Infinity;
      };
      /* 统一给每条记录贴一份「显示用」的副本：类型名 / 所属分组 / 类型色。
         按时间、按类型两种布局都从这里取叶子节点的字段，原始记录不被改动。 */
      const decorate = (r) => {
        const rawType = String((r && r.type) || "").trim();
        const type = rawType || "未分类";
        return Object.assign({}, r, {
          _mapType: type,
          _mapGroup: rawType ? this._calMapGroupOf(rawType) : "未分组",
          _mapColor: this._colorOf(type) || DEFAULT_TYPE_COLOR,
        });
      };
      const days = [];

      byDate.forEach((list, dateKey) => {
        const { minutes: dayMinutes } = this._statsTypeDurations(list);
        const groupMap = new Map();
        const groupOrder = [];
        (this.data.typeGroups || []).forEach((g) => {
          const name = String(g.name == null ? "" : g.name).trim() || "未分组";
          if (!groupMap.has(name)) {
            groupMap.set(name, {
              name,
              color: String(g.color || "").trim(),
              types: new Map(),
            });
            groupOrder.push(name);
          }
        });
        const ensureGroup = (name) => {
          if (!groupMap.has(name)) {
            groupMap.set(name, { name, color: "", types: new Map() });
            groupOrder.push(name);
          }
          return groupMap.get(name);
        };

        list.forEach((raw) => {
          /* 空类型单独归到「未分组」；不能拿显示名「未分类」去反查分组，
             以免用户真的建了同名类型时被误当成空类型。这些都在 decorate 里定好。 */
          const r = decorate(raw);
          const type = r._mapType;
          const groupName = r._mapGroup;
          const group = ensureGroup(groupName);
          let node = group.types.get(type);
          if (!node) {
            node = {
              name: type,
              groupName,
              key: this._calMapTypeKey(dateKey, groupName, type),
              color: r._mapColor,
              count: 0,
              minutes: 0,
              records: [],
            };
            group.types.set(type, node);
          }
          node.count += 1;
          node.records.push(r);
        });

        const groups = [];
        groupOrder.forEach((name) => {
          const g = groupMap.get(name);
          const types = Array.from(g.types.values());
          if (!types.length) return;
          types.forEach((t) => {
            t.minutes = dayMinutes.get(t.name) || 0;
            t.records.sort((a, b) => {
              const ta = String((a && a.time) || "");
              const tb = String((b && b.time) || "");
              return ta.localeCompare(tb, "zh-Hans-CN");
            });
          });
          types.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
          groups.push({
            name: g.name,
            /* 组色没配就跟随组里最大的类型，连线不会变成一片灰 */
            color: g.color || (types[0] && types[0].color) || DEFAULT_TYPE_COLOR,
            count: types.reduce((n, t) => n + t.count, 0),
            minutes: types.reduce((n, t) => n + t.minutes, 0),
            types,
            /* 只有一个类型且与分组同名：这一层只是重复，不再多画一颗节点 */
            collapsed: types.length === 1 && types[0].name === g.name,
          });
        });
        groups.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        const allTypes = [];
        groups.forEach((g) => g.types.forEach((t) => allTypes.push(t)));
        allTypes.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        /* 按时间排列的同一批记录：不分组、不重排类型，严格按当天时间先后；
           没有时间的记录排在最后。默认图谱直接读这一份，像当天的时间轴。 */
        const entries = list
          .slice()
          .sort((a, b) => {
            const ta = minuteOf(a);
            const tb = minuteOf(b);
            return ta === tb ? 0 : ta - tb;
          })
          .map(decorate);
        const [y, m, d] = dateKey.split("-").map((x) => parseInt(x, 10));
        const dateObj = new Date(y, m - 1, d);
        days.push({
          key: dateKey,
          day: d,
          weekday: weekdays[dateObj.getDay()],
          count: list.length,
          minutes: Array.from(dayMinutes.values()).reduce((n, v) => n + v, 0),
          groups,
          types: allTypes,
          entries,
        });
      });
      days.sort((a, b) => b.key.localeCompare(a.key));
      return days;
    }

    /* 图谱的 HTML：月 → 日期 → 分组（可省）/ 类型 → 记录。
       用 CSS 分层而不是 SVG 曲线图：节点要保留点击跳原文、右键修改、任务打勾，
       CSS 布局也能跟着思源标签页宽度自适应。日期层默认收起，只有一条枝先展开；
       同名的「分组 → 类型」会合并，避免「固定 → 固定」这种重复节点。 */
    _buildCalendarMapHtml() {
      const win = this._calMapWindow();
      const winKey = `${win.year}-${pad2(win.month + 1)}`;
      /* 换月后，上个月选中的某一天要清掉，否则整页会被筛成空。 */
      if (
        this._calTabMapDateKey &&
        this._calTabMapDateKey.slice(0, 7) !== winKey
      ) {
        this._calTabMapDateKey = "";
      }
      /* 自定义日期区间只服务当前这一个月：换月后清掉区间，
         关键词 / 时段 / 任务状态这几项跨月仍然有效。 */
      const custom = this._calMapCustom();
      const rangeStale =
        (custom.rangeFrom && custom.rangeFrom.slice(0, 7) !== winKey) ||
        (custom.rangeTo && custom.rangeTo.slice(0, 7) !== winKey);
      if (rangeStale) {
        custom.rangeFrom = "";
        custom.rangeTo = "";
      }
      if (custom.rangeFrom && custom.rangeTo && custom.rangeFrom > custom.rangeTo) {
        const swap = custom.rangeFrom;
        custom.rangeFrom = custom.rangeTo;
        custom.rangeTo = swap;
      }
      const tree = this._calMapTree();
      const layout = this._calTabMapLayout === "time" ? "time" : "type";
      const unit = this._calUnit();
      const shortUnit = unit.replace(/(记录|文档)$/, "");
      const total = tree.reduce((n, d) => n + d.count, 0);
      const totalMin = tree.reduce((n, d) => n + d.minutes, 0);
      if (!(this._calTabMapExpanded instanceof Set)) {
        this._calTabMapExpanded = new Set();
      }
      const expanded = this._calTabMapExpanded;
      /* 每个新月份默认展开最近一天，打开就有内容；同一月里用户收起后不抢开。 */
      if (this._calTabMapSeenMonth !== winKey && tree.length) {
        expanded.add("day:" + tree[0].key);
        this._calTabMapSeenMonth = winKey;
      }

      const selectedDate = this._calTabMapDateKey || "";
      const pickedTypes =
        this._calTabTypeFilter instanceof Set ? this._calTabTypeFilter : new Set();
      const taskTypesAvailable =
        this._taskTypes().length > 0 && this._calSource() !== "docs";
      const taskOnly =
        !!this._calTabTaskOnly && taskTypesAvailable;
      /* 自定义条件的生效值：关键词去首尾空白后判断；时段 / 状态只认合法值。 */
      const customKw = String(custom.kw || "").trim();
      const periodDef =
        CAL_MAP_PERIODS.find((p) => p.value === custom.period) || null;
      const statusKey =
        taskTypesAvailable &&
        (custom.status === "done" || custom.status === "todo")
          ? custom.status
          : "";
      const rangeFrom = custom.rangeFrom || "";
      const rangeTo = custom.rangeTo || "";
      const rangeActive = !!(rangeFrom || rangeTo);
      const customCount =
        (customKw ? 1 : 0) +
        (periodDef ? 1 : 0) +
        (statusKey ? 1 : 0) +
        (rangeActive ? 1 : 0);
      const customActive = customCount > 0;
      const filterActive =
        !!selectedDate ||
        pickedTypes.size > 0 ||
        taskOnly ||
        customActive;

      /* 42 格日期底表与整月月历同源：农历、节气、节日都复用
         _getLifelogCalendarSubtext() 与 Dock 月历那套格子样式，不再另造一套。
         日期格与区间格都跳过单日、区间自身，统计其它筛选叠加后的每日条数；
         相邻月的格子也分别取数，点一下就能跨月查看或直接选中那一天。 */
      const monthGrid = this._calMonthGrid(new Date(win.year, win.month, 1));
      const gridDays = monthGrid.days;
      const todayKey = this._calKey(new Date());
      const weekdayNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const weekdayHead = this._calWeekNames(monthGrid.weekStart);
      const gridRecords = new Map();
      const seenHeads = new Set();
      gridDays.forEach((cell) => {
        const head = cell.key.slice(0, 7);
        if (seenHeads.has(head)) return;
        seenHeads.add(head);
        const [headYear, headMonth] = head.split("-").map(Number);
        const list = this._calMapRecords({
          includeDate: false,
          includeRange: false,
          anchor: new Date(headYear, headMonth - 1, 1),
        });
        list.forEach((record) => {
          if (!gridRecords.has(record.date)) {
            gridRecords.set(record.date, []);
          }
          gridRecords.get(record.date).push(record);
        });
      });
      const dateSource = [];
      const dateCounts = new Map();
      gridDays.forEach((cell) => {
        if (!cell.inMonth) return;
        const list = gridRecords.get(cell.key) || [];
        list.forEach((record) => dateSource.push(record));
        if (list.length) dateCounts.set(cell.key, list.length);
      });
      const dateOptions = gridDays
        .filter((cell) => cell.inMonth && dateCounts.has(cell.key))
        .map((cell) => {
          const parts = cell.key.split("-").map((x) => parseInt(x, 10));
          const weekday =
            weekdayNames[new Date(parts[0], parts[1] - 1, parts[2]).getDay()];
          return {
            key: cell.key,
            year: parts[0],
            month: parts[1],
            day: parts[2],
            weekday,
            label: `${parts[1]}/${pad2(parts[2])}`,
            count: dateCounts.get(cell.key) || 0,
          };
        });
      const pickedDate = dateOptions.find((o) => o.key === selectedDate) || null;
      const dateButtonLabel = selectedDate
        ? pickedDate
          ? `${pickedDate.label} ${pickedDate.weekday}`
          : selectedDate.slice(5).replace("-", "/")
        : `${win.month + 1}月全月`;
      const dateButtonMeta = selectedDate
        ? `${pickedDate ? pickedDate.count : 0}${shortUnit}`
        : `${dateOptions.length} 天`;
      const dotsFor = (records) =>
        records
          .slice(0, 3)
          .map((record) => {
            const type = String((record && record.type) || "").trim();
            const color =
              safeColor(this._colorOf(type)) || DEFAULT_TYPE_COLOR;
            return `<span class="north-lifelog-cal-dot" style="--tt-dot:${color}"></span>`;
          })
          .join("");
      const subClassFor = (sub) =>
        "north-lifelog-cal-sub" +
        (sub.festival ? " is-festival" : "") +
        (sub.kind ? " kind-" + sub.kind : "");
      let dateCellsHtml = "";
      let rangeCellsHtml = "";
      gridDays.forEach((cell) => {
        const dayRecords = gridRecords.get(cell.key) || [];
        const count = dayRecords.length;
        const dateObj = cell.date;
        const weekday = weekdayNames[dateObj.getDay()];
        const baseCls = [
          "north-caltab-map-calday",
          "north-lifelog-cal-day",
          cell.inMonth ? "" : "other-month is-outside",
          cell.weekend ? "weekend" : "",
          cell.key === todayKey ? "today" : "",
          count ? "" : "is-empty",
        ]
          .filter(Boolean)
          .join(" ");
        const dayTitle = `${dateObj.getFullYear()}年${
          dateObj.getMonth() + 1
        }月${dateObj.getDate()}日 ${weekday}${
          cell.sub.text ? ` · ${cell.sub.text}` : ""
        }`;

        const on = selectedDate === cell.key;
        const dayCls = [baseCls, on ? "on" : ""].filter(Boolean).join(" ");
        const dayTip = `${dayTitle} · ${
          count ? `${count}${shortUnit}` : "没有记录"
        }`;
        dateCellsHtml += `<button class="${dayCls}" type="button" role="menuitemradio"
            aria-checked="${on}" data-caltab-map-date="${cell.key}"
            data-tip="${escapeHtml(dayTip)}"${
          count || on ? "" : " disabled"
        }>
            <span class="north-lifelog-cal-num">${dateObj.getDate()}</span>
            <span class="${subClassFor(cell.sub)}">${escapeHtml(
          cell.sub.text || ""
        )}</span>
            <span class="north-lifelog-cal-dots">${dotsFor(dayRecords)}</span>
            <span class="north-caltab-map-calcount">${
              count ? `${count}${shortUnit}` : "—"
            }</span>
        </button>`;

        const isStart = cell.key === rangeFrom;
        const isEnd = !!rangeTo && cell.key === rangeTo;
        const inRange =
          !!rangeFrom &&
          (rangeTo
            ? cell.key >= rangeFrom && cell.key <= rangeTo
            : cell.key === rangeFrom);
        const rangeCls = [
          baseCls,
          "north-caltab-map-rangecal",
          inRange ? "is-inrange" : "",
          isStart ? "is-range-start" : "",
          isEnd ? "is-range-end" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const rangeTip = `${dayTitle} · ${
          count ? `${count}${shortUnit}` : "没有记录"
        }`;
        rangeCellsHtml += `<button class="${rangeCls}" type="button"
            data-caltab-map-range="${cell.key}" data-tip="${escapeHtml(
          rangeTip
        )}" aria-pressed="${inRange}">
            <span class="north-lifelog-cal-num">${dateObj.getDate()}</span>
            <span class="${subClassFor(cell.sub)}">${escapeHtml(
          cell.sub.text || ""
        )}</span>
            <span class="north-lifelog-cal-dots">${dotsFor(dayRecords)}</span>
            <span class="north-caltab-map-calcount">${
              count ? `${count}${shortUnit}` : "·"
            }</span>
        </button>`;
      });
      const shortMD = (key) => `${Number(key.slice(5, 7))}/${key.slice(8, 10)}`;
      const rangeLabel =
        rangeFrom && rangeTo
          ? rangeFrom === rangeTo
            ? `${shortMD(rangeFrom)} 单日`
            : `${shortMD(rangeFrom)} – ${shortMD(rangeTo)}`
          : rangeFrom
          ? `从 ${shortMD(rangeFrom)} 起`
          : rangeTo
          ? `到 ${shortMD(rangeTo)} 止`
          : "不限";

      /* 类型选项：类型名取整月（不受日期 / 自定义条件收窄），条数跟着
         已选日期与自定义条件走；这样换条件时类型清单不会越筛越少。 */
      const typeBase = this._calMapRecords({
        includeType: false,
        includeDate: false,
        includeCustom: false,
      });
      const typeCountSource = this._calMapRecords({ includeType: false });
      const typeCounts = new Map();
      typeCountSource.forEach((r) => {
        const name = String((r && r.type) || "").trim();
        if (name) typeCounts.set(name, (typeCounts.get(name) || 0) + 1);
      });
      const typeNames = new Set();
      typeBase.forEach((r) => {
        const name = String((r && r.type) || "").trim();
        if (name) typeNames.add(name);
      });
      const typeOptions = Array.from(typeNames)
        .map((name) => ({
          name,
          count: typeCounts.get(name) || 0,
          color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
        }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      const pickedTypeNames = typeOptions
        .filter((o) => pickedTypes.has(o.name))
        .map((o) => o.name);
      const pickedCount = pickedTypes.size;
      const typeButtonLabel =
        pickedCount === 0
          ? "全部类型"
          : pickedCount === 1
          ? pickedTypeNames[0] || Array.from(pickedTypes)[0] || "已选类型"
          : `已选 ${pickedCount} 类`;
      const typeButtonMeta =
        pickedCount === 0
          ? `${typeOptions.length} 类`
          : `${pickedCount}/${typeOptions.length}`;

      const mapMenu =
        this._calTabMapMenu === "date" ||
        this._calTabMapMenu === "type" ||
        this._calTabMapMenu === "custom"
          ? this._calTabMapMenu
          : "";
      const dateMenuOpen = mapMenu === "date";
      const typeMenuOpen = mapMenu === "type";
      const customMenuOpen = mapMenu === "custom";
      const pickerYear = this._calMapPickYear();
      const datePickerOpen = dateMenuOpen && !!pickerYear;
      const customPickerOpen = customMenuOpen && !!pickerYear;
      const dropChev =
        '<svg class="north-caltab-map-dropchev" viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
      const funnelIcon =
        '<svg class="north-caltab-map-filtericon" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M4 5h16l-6 7v5.5l-4 2V12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
      const typeOptionHtml = typeOptions
        .map((o) => {
          const on = pickedTypes.has(o.name);
          return `<button class="north-caltab-map-opt north-caltab-map-typeopt${
            on ? " on" : ""
          }" type="button" role="menuitemcheckbox" aria-checked="${on}" data-caltab-map-tfilter="${escapeHtml(
            o.name
          )}" style="--tt-c:${o.color}" data-tip="${escapeHtml(
            o.name
          )} · ${o.count}${shortUnit}">
              <i class="north-caltab-map-optdot"></i>
              <span class="north-caltab-map-optname">${escapeHtml(o.name)}</span>
              <em class="north-caltab-map-optmeta">${o.count}${shortUnit}</em>
              <span class="north-caltab-map-optcheck"></span>
          </button>`;
        })
        .join("");
      const weekHeadHtml = weekdayHead
        .map(
          (n) =>
            `<span class="north-lifelog-calendar-weekday-header">${escapeHtml(
              n
            )}</span>`
        )
        .join("");
      const periodChipsHtml = [
        `<button class="north-caltab-map-fchip${
          periodDef ? "" : " on"
        }" type="button" data-caltab-map-period="" data-tip="全天不限时段">全天</button>`,
      ]
        .concat(
          CAL_MAP_PERIODS.map(
            (p) =>
              `<button class="north-caltab-map-fchip${
                periodDef && periodDef.value === p.value ? " on" : ""
              }" type="button" data-caltab-map-period="${p.value}" data-tip="${escapeHtml(
                `${p.label} ${p.time}`
              )}">${p.label}</button>`
          )
        )
        .join("");
      const statusChipsHtml = taskTypesAvailable
        ? [
            ["", "全部", "不限任务完成状态"],
            ["todo", "待完成", "只看任务类型里还没完成的记录"],
            ["done", "已完成", "只看任务类型里已经完成的记录"],
          ]
            .map(
              ([value, label, tip]) =>
                `<button class="north-caltab-map-fchip${
                  statusKey === value ? " on" : ""
                }" type="button" data-caltab-map-status="${value}" data-tip="${tip}">${label}</button>`
            )
            .join("")
        : "";
      const rangeHint =
        rangeFrom && !rangeTo
          ? `已选开始日 ${shortMD(rangeFrom)}，再点一天作为结束日`
          : rangeActive
          ? `已选 ${rangeLabel}；再点任意一天可重新选择区间`
          : "先点开始日，再点结束日；只点一天就是单日。";
      const statusHint =
        statusKey === "done"
          ? "只看已勾完成的任务记录"
          : statusKey === "todo"
          ? "只看还没完成的任务记录"
          : "全部记录（不限完成状态）";

      const filterHtml = `<div class="north-caltab-map-filters">
          <div class="north-caltab-map-filterctl">
              <span class="north-caltab-map-filterlabel">日期</span>
              <div class="north-caltab-map-drop${dateMenuOpen ? " open" : ""}">
                  <button class="north-caltab-map-dropbtn${
                    selectedDate ? " is-active" : ""
                  }${dateMenuOpen ? " open" : ""}" type="button"
                      data-caltab-map-menu="date" aria-haspopup="dialog"
                      aria-expanded="${dateMenuOpen}" data-tip="按日期筛选">
                      <span class="north-caltab-map-dropvalue">${escapeHtml(
                        dateButtonLabel
                      )}</span>
                      <em class="north-caltab-map-dropmeta">${escapeHtml(
                        dateButtonMeta
                      )}</em>
                      ${dropChev}
                  </button>
                  <div class="north-caltab-map-menu north-caltab-map-datemenu${
                    dateMenuOpen ? " open" : ""
                  }" role="dialog" aria-label="按月份和日期筛选">
                      <div class="north-caltab-map-menuhead">
                          <span class="north-caltab-map-menutitle">按日期筛选</span>
                          <span class="north-caltab-map-menusub">${
                            dateOptions.length
                          } 天有记录</span>
                      </div>
                      ${this._calMapMonthBarHtml(win, dateMenuOpen)}
                      ${
                        datePickerOpen
                          ? this._calMapMonthPickerHtml()
                          : `<div class="north-caltab-map-datecal">
                          <button class="north-caltab-map-opt north-caltab-map-allopt north-caltab-map-monthall${
                            selectedDate ? "" : " on"
                          }" type="button" role="menuitemradio"
                              aria-checked="${!selectedDate}"
                              data-caltab-map-date="">
                              <span class="north-caltab-map-monthalltext">
                                  <span class="north-caltab-map-monthalllabel">全月</span>
                                  <span class="north-caltab-map-monthallmeta">${
                                    dateSource.length
                                  }${shortUnit} · ${
                                    dateOptions.length
                                  } 天有记录</span>
                              </span>
                              <span class="north-caltab-map-optcheck"></span>
                          </button>
                          <div class="north-lifelog-calendar-weekday-row">${weekHeadHtml}</div>
                          <div class="north-lifelog-cal-grid north-caltab-map-calgrid42">${dateCellsHtml}</div>
                      </div>
                      <div class="north-caltab-map-menufoot">点上方年月可切年份和月份；点有记录的日期只看当天，点「全月」回到整月。</div>`
                      }
                  </div>
              </div>
          </div>
          <div class="north-caltab-map-filterctl">
              <span class="north-caltab-map-filterlabel">类型</span>
              <div class="north-caltab-map-drop${typeMenuOpen ? " open" : ""}">
                  <button class="north-caltab-map-dropbtn${
                    pickedCount ? " is-active" : ""
                  }${typeMenuOpen ? " open" : ""}" type="button"
                      data-caltab-map-menu="type" aria-haspopup="menu"
                      aria-expanded="${typeMenuOpen}" data-tip="按类型筛选（可多选）">
                      <span class="north-caltab-map-dropvalue">${escapeHtml(
                        typeButtonLabel
                      )}</span>
                      <em class="north-caltab-map-dropmeta">${escapeHtml(
                        typeButtonMeta
                      )}</em>
                      ${dropChev}
                  </button>
                  <div class="north-caltab-map-menu north-caltab-map-typemenu${
                    typeMenuOpen ? " open" : ""
                  }" role="menu" aria-label="按类型筛选">
                      <div class="north-caltab-map-menuhead">
                          <span class="north-caltab-map-menutitle">按类型筛选</span>
                          <span class="north-caltab-map-menuheadside">
                              <span class="north-caltab-map-menusub">${
                                pickedCount
                                  ? `已选 ${pickedCount} / ${typeOptions.length} 类`
                                  : `${typeOptions.length} 类`
                              }</span>
                              ${
                                pickedCount
                                  ? `<button class="north-caltab-map-menureset" type="button" data-caltab-map-tfilter="">清除</button>`
                                  : ""
                              }
                          </span>
                      </div>
                      <div class="north-caltab-map-options north-caltab-map-typeoptions">
                          ${typeOptionHtml}
                      </div>
                      <div class="north-caltab-map-menufoot">可多选，选中的类型会叠加；再点一次取消。</div>
                  </div>
              </div>
          </div>
          <div class="north-caltab-map-filterctl">
              <div class="north-caltab-map-drop${customMenuOpen ? " open" : ""}">
                  <button class="north-caltab-map-dropbtn north-caltab-map-custombtn${
                    customActive ? " is-active" : ""
                  }${customMenuOpen ? " open" : ""}" type="button"
                      data-caltab-map-menu="custom" aria-haspopup="dialog"
                      aria-expanded="${customMenuOpen}"
                      data-tip="自定义筛选：日期区间、关键词、时段、任务状态">
                      ${funnelIcon}
                      <span class="north-caltab-map-dropvalue">自定义筛选</span>
                      <em class="north-caltab-map-dropmeta">${
                        customActive ? `${customCount} 项` : "不限"
                      }</em>
                      ${dropChev}
                  </button>
                  <div class="north-caltab-map-menu north-caltab-map-custommenu${
                    customMenuOpen ? " open" : ""
                  }" role="dialog" aria-label="自定义筛选">
                      <div class="north-caltab-map-menuhead">
                          <span class="north-caltab-map-menutitle">自定义筛选</span>
                          <span class="north-caltab-map-menuheadside">
                              <span class="north-caltab-map-menusub">${
                                customActive
                                  ? `已生效 ${customCount} 项`
                                  : "按需组合条件"
                              }</span>
                              ${
                                customActive
                                  ? `<button class="north-caltab-map-menureset" type="button" data-caltab-map-custom-clear>清空</button>`
                                  : ""
                              }
                          </span>
                      </div>
                      <div class="north-caltab-map-custombody">
                          <section class="north-caltab-map-customsec north-caltab-map-rangesec">
                              <div class="north-caltab-map-sechead">
                                  <span class="north-caltab-map-sectitle">日期范围</span>
                                  <span class="north-caltab-map-secmeta">${escapeHtml(
                                    rangeLabel
                                  )}</span>
                                  ${
                                    rangeActive
                                      ? `<button class="north-caltab-map-seclink" type="button" data-caltab-map-custom-reset="range">不限</button>`
                                      : ""
                                  }
                              </div>
                              ${this._calMapMonthBarHtml(
                                win,
                                customMenuOpen
                              )}
                              ${
                                customPickerOpen
                                  ? this._calMapMonthPickerHtml()
                                  : `<div class="north-caltab-map-rangecal">
                                  <div class="north-lifelog-calendar-weekday-row">${weekHeadHtml}</div>
                                  <div class="north-lifelog-cal-grid north-caltab-map-rangegrid42">${rangeCellsHtml}</div>
                              </div>
                              <div class="north-caltab-map-rangehint">${escapeHtml(
                                rangeHint
                              )}</div>`
                              }
                          </section>
                          <div class="north-caltab-map-customside">
                              <section class="north-caltab-map-customsec">
                                  <div class="north-caltab-map-sechead">
                                      <span class="north-caltab-map-sectitle">关键词</span>
                                      <span class="north-caltab-map-secmeta">${
                                        customKw ? "内容包含" : "不限"
                                      }</span>
                                  </div>
                                  <div class="north-caltab-map-kwbox">
                                      <input class="north-caltab-map-kwinput" type="text"
                                          maxlength="60" autocomplete="off"
                                          value="${escapeHtml(String(custom.kw || ""))}"
                                          placeholder="输入关键词，筛选记录内容"
                                          data-caltab-map-custom-kw />
                                      ${
                                        customKw
                                          ? `<button class="north-caltab-map-kwclear" type="button" data-caltab-map-custom-kwclear aria-label="清空关键词" data-tip="清空关键词"><svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg></button>`
                                          : ""
                                      }
                                  </div>
                              </section>
                              <section class="north-caltab-map-customsec">
                                  <div class="north-caltab-map-sechead">
                                      <span class="north-caltab-map-sectitle">时段</span>
                                      <span class="north-caltab-map-secmeta">${
                                        periodDef
                                          ? `${periodDef.label} ${periodDef.time}`
                                          : "全天不限时段"
                                      }</span>
                                  </div>
                                  <div class="north-caltab-map-fchips">${periodChipsHtml}</div>
                              </section>
                              ${
                                taskTypesAvailable
                                  ? `<section class="north-caltab-map-customsec">
                                      <div class="north-caltab-map-sechead">
                                          <span class="north-caltab-map-sectitle">任务状态</span>
                                          <span class="north-caltab-map-secmeta">${statusHint}</span>
                                      </div>
                                      <div class="north-caltab-map-fchips">${statusChipsHtml}</div>
                                  </section>`
                                  : `<div class="north-caltab-map-customnote">配置任务类型后，可在这里筛选「待完成 / 已完成」的记录。</div>`
                              }
                              <div class="north-caltab-map-customtip">自定义条件与上方日期、类型筛选同时生效，结果会实时叠加。</div>
                          </div>
                      </div>
                  </div>
              </div>
          </div>
          <span class="north-caltab-map-result${
            filterActive ? " is-active" : ""
          }">当前显示 <b>${total}</b> ${escapeHtml(unit)}${
            filterActive ? " · 已筛选" : ""
          }</span>
          ${
            filterActive
              ? `<button class="north-caltab-map-clear" type="button" data-caltab-map-clear>重置筛选</button>`
              : ""
          }
      </div>`;

      if (!total) {
        const docsEmpty = this._calSource() === "docs";
        const noRecordsAtAll =
          this._calMapRecords({
            includeDate: false,
            includeType: false,
            includeTask: false,
            includeCustom: false,
          }).length === 0;
        const title = docsEmpty
          ? "图谱需要「记录」数据源"
          : !noRecordsAtAll && filterActive
          ? "当前筛选没有匹配的记录"
          : "这个月还没有记录";
        const desc = docsEmpty
          ? "当前日历数据源是「创建的文档」，文档没有类型，图谱展不出枝干。去「设置 → 日历」把数据源切回「记录」即可。"
          : !noRecordsAtAll && filterActive
          ? "调一下日期、类型或自定义条件，或者点上面的「重置筛选」看整月。"
          : "按「时间 类型：内容」记下第一条，这里就会长出一张按日期展开的图谱。";
        return `<div class="north-caltab-map">
            ${docsEmpty ? "" : filterHtml}
            <div class="north-caltab-map-empty">
                <div class="north-caltab-map-empty-title">${title}</div>
                <div class="north-caltab-map-empty-desc">${desc}</div>
            </div>
        </div>`;
      }

      /* 连线宽度按占比开方压到 1~4px，既能看出主次，又不会粗成色块。 */
      const lineW = (count) => {
        const p = total > 0 ? count / total : 0;
        return (1 + Math.sqrt(p) * 3).toFixed(2);
      };
      const maxDayCount = Math.max(1, ...tree.map((d) => d.count));
      const typeSet = new Set();

      /* 记录叶子节点：两种布局共用同一颗「带类型色的圆角节点」。
         按时间时节点里带类型小标签；按类型时父节点已经是类型，不再重复写。
         仍然复用 data-cal-id 的点击行为（跳原文、右键修改、任务打勾）。 */
      const leafHtml = (r) => {
        const isTask = this._isTaskRecord(r);
        const done = !!(r && r.done);
        const hint = this._iconHint(r);
        const tip = `${r.time || ""} ${r._mapType || ""}：${this._brToSpace(
          r.content
        )}${hint ? ` (${hint})` : ""}`.trim();
        return `<div class="north-caltab-map-leaf${
          isTask ? " is-task" : ""
        }${done ? " is-done" : ""}" style="--tt-c:${
          r._mapColor || DEFAULT_TYPE_COLOR
        }" data-cal-id="${escapeHtml(r.id || "")}" data-tip="${escapeHtml(
          tip
        )}">
            <span class="north-caltab-map-leaftime">${escapeHtml(
              r.time || "--:--"
            )}</span>
            ${
              layout === "time"
                ? `<span class="north-caltab-map-leaftype">${escapeHtml(
                    r._mapType || "未分类"
                  )}</span>`
                : ""
            }
            <span class="north-caltab-map-leaftext">${escapeHtml(
              this._brToSpace(r.content || "")
            )}</span>
            ${done ? this._taskDoneBadge() : ""}
        </div>`;
      };

      /* 思维导图的每一颗子节点都包一层 .north-caltab-map-branch：
         父节点右侧的连线先到一条竖主干，再由主干分出短横线接到这里。
         包一层是为了让展开后很高的子节点（比如带记录的类型）也能把
         接入点稳定在自己的垂直中点，连线不会被长内容带偏。 */
      const wrapBranch = (inner) =>
        `<div class="north-caltab-map-branch">${inner}</div>`;

      const typeHtml = (t) => {
        const open = expanded.has(t.key);
        const records = open
          ? `<div class="north-caltab-map-kids north-caltab-map-reckids">${t.records
              .map((r) => wrapBranch(leafHtml(r)))
              .join("")}</div>`
          : "";
        return `<div class="north-caltab-map-type${
          open ? " open" : ""
        }" style="--tt-c:${t.color};--tt-w:${lineW(t.count)}px">
            <button class="north-caltab-map-typenode" type="button"
                data-caltab-map-toggle="${escapeHtml(t.key)}"
                aria-expanded="${open}">
                <span class="north-caltab-map-dot"></span>
                <span class="north-caltab-map-typename">${escapeHtml(
                  t.name
                )}</span>
                <span class="north-caltab-map-count">${t.count}</span>
                ${
                  t.minutes
                    ? `<span class="north-caltab-map-duration">${this._fmtStatsDur(
                        t.minutes
                      )}</span>`
                    : ""
                }
                <svg class="north-caltab-map-chev" viewBox="0 0 24 24"
                    width="11" height="11" aria-hidden="true">
                    <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor"
                        stroke-width="2" stroke-linecap="round"
                        stroke-linejoin="round"></path>
                </svg>
            </button>
            ${records}
        </div>`;
      };

      const groupHtml = (g) => {
        /* 只有一个同名类型的组直接并到日期下面，去掉重复的一层标签。 */
        if (g.collapsed) {
          return g.types.map((t) => wrapBranch(typeHtml(t))).join("");
        }
        /* 非拍平的分组本身也是日期的一颗子节点，必须和其它子节点一样
           包进 branch：否则它右边的类型节点有连线，左边父节点的竖主干
           却在分组这一行断掉，看起来就是「父节点没连上」。 */
        return wrapBranch(`<div class="north-caltab-map-group"
            style="--tt-g:${g.color};--tt-w:${lineW(g.count)}px">
            <div class="north-caltab-map-groupnode">
                <span class="north-caltab-map-groupdot"></span>
                <span class="north-caltab-map-groupname">${escapeHtml(
                  g.name
                )}</span>
                <span class="north-caltab-map-groupcount">${g.count}</span>
                ${
                  g.minutes
                    ? `<span class="north-caltab-map-duration">${this._fmtStatsDur(
                        g.minutes
                      )}</span>`
                    : ""
                }
            </div>
            <div class="north-caltab-map-kids north-caltab-map-typekids">
                ${g.types.map((t) => wrapBranch(typeHtml(t))).join("")}
            </div>
        </div>`);
      };

      const dayHtml = tree
        .map((d) => {
          const dayKey = "day:" + d.key;
          const open = expanded.has(dayKey);
          d.types.forEach((t) => typeSet.add(t.name));
          const tags = d.types
            .slice(0, 3)
            .map(
              (t) =>
                `<span class="north-caltab-map-daytag"><i style="background:${
                  t.color
                }"></i>${escapeHtml(t.name)}<em>${t.count}</em></span>`
            )
            .join("");
          const more =
            d.types.length > 3
              ? `<span class="north-caltab-map-daymore">+${
                  d.types.length - 3
                }</span>`
              : "";
          const power = Math.max(
            8,
            Math.round((d.count / maxDayCount) * 100)
          );
          const bodyInner =
            layout === "type"
              ? d.groups.map(groupHtml).join("")
              : d.entries.map((r) => wrapBranch(leafHtml(r))).join("");
          const body = open
            ? `<div class="north-caltab-map-kids north-caltab-map-daychildren">${bodyInner}</div>`
            : "";
          return `<div class="north-caltab-map-day${
            open ? " open" : ""
          }" style="--tt-w:${lineW(d.count)}px">
              <button class="north-caltab-map-daynode" type="button"
                  data-caltab-map-toggle="${escapeHtml(dayKey)}"
                  aria-expanded="${open}">
                  <span class="north-caltab-map-daydate">
                      <span class="north-caltab-map-daynum">${pad2(d.day)}</span>
                      <span class="north-caltab-map-dayweek">${d.weekday}</span>
                  </span>
                  <span class="north-caltab-map-daymain">
                      <span class="north-caltab-map-daymeta">
                          <b>${d.count}</b> ${shortUnit}
                          ${
                            d.minutes
                              ? ` · ${this._fmtStatsDur(d.minutes)}`
                              : ""
                          }
                      </span>
                      <span class="north-caltab-map-daytags">${tags}${more}</span>
                      <span class="north-caltab-map-daymeter"><i style="width:${power}%"></i></span>
                  </span>
                  <svg class="north-caltab-map-chev" viewBox="0 0 24 24"
                      width="12" height="12" aria-hidden="true">
                      <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor"
                          stroke-width="2" stroke-linecap="round"
                          stroke-linejoin="round"></path>
                  </svg>
              </button>
              ${body}
          </div>`;
        })
        .map((row) => wrapBranch(row))
        .join("");

      return `<div class="north-caltab-map">
          ${filterHtml}
          <div class="north-caltab-map-hint">
              <span>${
                layout === "type"
                  ? "点日期向右展开当天 · 点类型向右展开记录节点"
                  : "点日期向右展开当天 · 每条记录是一颗节点，按时间从上往下排"
              }</span>
              <div class="north-caltab-map-modes">
                  <button class="north-caltab-map-mode${
                    layout === "time" ? " on" : ""
                  }" type="button" data-caltab-map-layout="time"
                      data-tip="按当天记录的时间先后排列">按时间</button>
                  <button class="north-caltab-map-mode${
                    layout === "type" ? " on" : ""
                  }" type="button" data-caltab-map-layout="type"
                      data-tip="先按类型汇总，再展开记录">按类型</button>
              </div>
          </div>
          <div class="north-caltab-map-canvas">
              <div class="north-caltab-map-rootcol">
                  <div class="north-caltab-map-root">
                      <span class="north-caltab-map-rootyear">${win.year}年</span>
                      <span class="north-caltab-map-rootmonth">${
                        win.month + 1
                      }月</span>
                      <span class="north-caltab-map-rootmeta">${total} ${unit}</span>
                      <span class="north-caltab-map-rootmeta">${
                        totalMin ? `${this._fmtStatsDur(totalMin)} · ` : ""
                      }${tree.length} 天有记录</span>
                  </div>
                  <div class="north-caltab-map-legend">${typeSet.size} 种类型 · 按最近日期排列</div>
              </div>
              <div class="north-caltab-map-kids north-caltab-map-daykids">${dayHtml}</div>
          </div>
      </div>`;
    }

    /* 时间轴视图要显示的日期序列（周 / 三日 / 日共用）。
       三档的区别只有「几天」和「起点在哪」，所以写成三个明确分支而不是嵌套三元：
         周 —— 对齐到周首，整周 7 天，第一列与月视图一致；
         三日 —— 从锚点前一天起 3 天，锚点**居中**（昨天 / 今天 / 明天）；
         日 —— 就是锚点当天。
       三日为什么不让锚点排第一：这是记录工具，未来那两天基本是空的，
       全堆在后面看着像坏了。想改成「从锚点起三天」，把 -1 改成 0 即可。
       三档都是「包含锚点的窗口」，跟「今天」按钮的行为对得上。 */
    _calTimelineDays(anchor, view) {
      const base = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
      let count;
      let start;
      if (view === "week") {
        count = 7;
        start = this._calTabWeekStartDate(anchor);
      } else if (view === "three") {
        count = 3;
        start = new Date(base.getFullYear(), base.getMonth(), base.getDate() - 1);
      } else {
        count = 1;
        start = base;
      }
      const days = [];
      for (let i = 0; i < count; i++) {
        days.push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
      }
      return days;
    }

    /* 时间轴视图的标题：这一段是几天就列几天的起止。跨年时右侧也写全年份。
       只有一天时不写成「9月11日 – 9月11日」，改成带上星期 ——
       日视图里标题就是唯一的信息来源，星期比重复一遍日期有用。 */
    _calRangeTitle(start, count) {
      if (count === 1) {
        const wd = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][
          start.getDay()
        ];
        return `${start.getFullYear()}年${start.getMonth() + 1}月${start.getDate()}日 ${wd}`;
      }
      const e = new Date(start.getFullYear(), start.getMonth(), start.getDate() + count - 1);
      const left = `${start.getFullYear()}年${start.getMonth() + 1}月${start.getDate()}日`;
      const right =
        e.getFullYear() === start.getFullYear()
          ? `${e.getMonth() + 1}月${e.getDate()}日`
          : `${e.getFullYear()}年${e.getMonth() + 1}月${e.getDate()}日`;
      return `${left} – ${right}`;
    }

    /* 翻页箭头的提示语：跟着视图走，周视图里说「上个月」就串了 */
    _calStepTip(view, dir) {
      const before = dir === "prev";
      /* 工作台（合并后的总览段位）按「记录统计」那套周期翻，提示语跟着周期走。
         日 / 周 / 月 / 年四档都要有说法 —— 少一档就会把「日」说成「上个月」。 */
      if (view === "board") {
        const p = this._calTabStatsPeriod || "year";
        if (p === "day") return before ? "前一天" : "后一天";
        if (p === "week") return before ? "上一周" : "下一周";
        if (p === "year") return before ? "上一年" : "下一年";
        return before ? "上个月" : "下个月";
      }
      /* 指标视图按「查看范围」的步长挪窗口，提示语就把步长写出来 */
      if (view === "metric") {
        const days = parseInt(this._calTabMetricScope, 10);
        const n = Number.isFinite(days) && days > 0 ? days : 30;
        return before ? `往前 ${n} 天` : `往后 ${n} 天`;
      }
      if (view === "week") return before ? "上一周" : "下一周";
      /* 习惯视图按自己选的周期翻：日 / 周 / 月 / 范围各有各的步长，
         年就是原来的行为（翻整年） */
      if (view === "habit") {
        const p = this._calTabHabitPeriod || "year";
        if (p === "day") return before ? "前一天" : "后一天";
        if (p === "week") return before ? "上一周" : "下一周";
        if (p === "month") return before ? "上个月" : "下个月";
        if (p === "range") return before ? "上一段" : "下一段";
        return before ? "上一年" : "下一年";
      }
      /* 三日与日视图都是「一天一格」地翻，提示语一致 */
      if (view === "three" || view === "day") return before ? "前一天" : "后一天";
      return before ? "上个月" : "下个月";
    }

    /* ============================================================
     * 日历标签页 · 统计视图（第五个段位）—— 版式参考 lumina 统计页：
     * 开头是「周期概览」数字卡网格（直接铺在页面上，不套卡片框），
     * 之后由一张张「卡片区块」纵排，区块头左标题、右副题、下有分隔线：
     * 每日分布（带轨道的柱状）/ 每日走势（SVG 折线 + 淡色面积 + 峰顶实心点）/
     * 类型分布（胶囊芯片网格，右侧是记录条数、悬停看累计用时）/
     * 全年记录热力（GitHub 式格子，列=周）。
     * 工具栏的标题与翻页箭头沿用：翻的是统计周期（周 / 月 / 年）。
     * 数据 = 当前数据源 + 当前类型筛选，与其它视图同一份口径；
     * 点柱子跳到对应的天 / 月视图。
     * ============================================================ */
    /* 按类型累计「时长(分钟)」与「条数」。时长口径与时间轴 / 表格同源
       （_resolveDayRanges，跟着「时间计算模式」走）：按天分组后，
       结束模式算「上一条 → 本条」，开始模式算「本条 → 下一条开始」；
       当天没有参照的那条按最小跨度计；显式区间优先；不跨天；
       时间解析不出的记录不计，没有类型的不累计。 */
    _statsTypeDurations(records) {
      const minutes = new Map();
      const counts = new Map();
      const byDay = new Map();
      (records || []).forEach((r) => {
        if (!r || !r.date) return;
        const range = this._parseTimeRange(r.time);
        if (!range) return;
        if (!byDay.has(r.date)) byDay.set(r.date, []);
        byDay.get(r.date).push({ rec: r, range });
      });
      byDay.forEach((list) => {
        list.sort((a, b) => a.range.start - b.range.start);
        const ranges = this._resolveDayRanges(list);
        list.forEach((x, i) => {
          const type = (x.rec.type || "").trim();
          if (!type) return;
          minutes.set(type, (minutes.get(type) || 0) + ranges[i].dur);
          counts.set(type, (counts.get(type) || 0) + 1);
        });
      });
      return { minutes, counts };
    }

    /* 分钟 → 「X时Y分」（小时不进位成天，与轻语时长口径一致） */
    _fmtStatsDur(min) {
      const h = Math.floor(min / 60);
      const mm = Math.round(min % 60);
      return h > 0 ? `${h}时${mm}分` : `${mm}分`;
    }

    /* 分钟 → 紧凑时长（`4h31m` / `53m` / `2天3h`）。
       工作台「类型」那张卡的时长汇总与坐标轴用这一款：一行一个数，比
       「4时31分」短一截，横条后面才挂得下标签；超过一天改用「天 + 时」，
       否则「一年窗口」会读出「812时30分」这种没人愿意数的数。
       其余视图继续走 _fmtStatsDur —— 同一份分钟数，两种写法各自合适。 */
    _fmtDurShort(min) {
      const total = Math.max(0, Math.round(min || 0));
      if (total < 60) return `${total}m`;
      const h = Math.floor(total / 60);
      const m = total % 60;
      if (h < 24) return m ? `${h}h${m}m` : `${h}h`;
      const d = Math.floor(h / 24);
      const hh = h % 24;
      return hh ? `${d}天${hh}h` : `${d}天`;
    }

    /* 「记录统计」那一整套区块：一次算完，把**每一块**交出去，由宿主自己拼顺序。
       合并成一个工作台之后它只有工作台一个宿主了，但仍然拆开 ——
       这些区块之间共享一大堆中间量（周期、锚点、dayCount、bars、trendPoints…），
       拆成十几个独立方法只会让它们各自重算一遍；只把「怎么拼」交出去最省。 */
    _buildStatsParts() {
      const period = this._calTabStatsPeriod || "year";
      const anchor =
        this._calTabStatsAnchor instanceof Date ? this._calTabStatsAnchor : new Date();
      const { start, end, label, bars } = this._computeLifeLogDockPeriod(period, anchor);
      const records = this._filterLifeLogDockByRange(
        this._calTabFilteredRecords(),
        start,
        end
      );
      const unit = this._calUnit();
      const todayKey = this._calKey(new Date());
      const now = new Date();

      /* —— 按天 / 按月计数（当前筛选口径） —— */
      const dayCount = {};
      const monthCount = {};
      records.forEach((r) => {
        if (!r || !r.date) return;
        dayCount[r.date] = (dayCount[r.date] || 0) + 1;
        const m = r.date.substring(0, 7);
        if (m) monthCount[m] = (monthCount[m] || 0) + 1;
      });
      const totalCount = records.length;
      const uniqueDays = Object.keys(dayCount).length;

      /* —— 类型分布：按类型累计「时长」与「条数」，纯展示不可点 ——
         芯片右侧显示条数，悬停气泡显示用时（时长规则见 _statsTypeDurations） */
      const chipStats = this._statsTypeDurations(records);
      const typeRows = Array.from(chipStats.counts.keys())
        .map((name) => ({
          name,
          cnt: chipStats.counts.get(name) || 0,
          min: chipStats.minutes.get(name) || 0,
          color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
        }))
        .sort((a, b) => b.min - a.min);

      /* ==================== 每日分布：轨道柱 ==================== */
      const countOf = (b) =>
        period === "year"
          ? monthCount[b.date.getFullYear() + "-" + String(b.month).padStart(2, "0")] || 0
          : dayCount[b.key] || 0;
      const maxCnt = Math.max(1, ...bars.map(countOf));
      const barsHtml = bars
        .map((b) => {
          const cnt = countOf(b);
          const pct = Math.round((cnt / maxCnt) * 100);
          const isToday =
            period === "year"
              ? b.month === now.getMonth() + 1 && b.date.getFullYear() === now.getFullYear()
              : b.key === todayKey;
          /* 周 / 月的柱子跳到那天的日视图；年的柱子跳到那月的月视图 */
          const jump =
            period === "year"
              ? `${b.date.getFullYear()}-${String(b.month).padStart(2, "0")}`
              : b.key;
          const tip =
            period === "year"
              ? `${b.date.getFullYear()}年${b.month}月 · ${cnt} ${unit}`
              : `${b.key} · ${cnt} ${unit}`;
          const cls = ["north-caltab-stats-bcol"];
          if (isToday) cls.push("is-today");
          return `<div class="${cls.join(" ")}" data-caltab-statbar="${jump}" data-tip="${escapeHtml(
            tip
          )}">
                    <span class="north-caltab-stats-bcount">${cnt > 0 ? cnt : "0"}</span>
                    <div class="north-caltab-stats-btrack"><i class="north-caltab-stats-bfill" style="height:${pct}%"></i></div>
                    <span class="north-caltab-stats-blabel">${b.label}</span>
                </div>`;
        })
        .join("");
      const distTitle = period === "year" ? "月度分布" : "每日分布";
      const distMods =
        (period === "week" ? " is-week" : "") + (period === "year" ? " is-year" : "");

      /* ==================== 每日走势：SVG 折线 + 面积 ==================== */
      let trendPoints;
      let trendLabels;
      if (period === "year") {
        /* 年视图：全年逐日一条线（一年 365 天，标题是「每日走势」就得按天） */
        const y = anchor.getFullYear();
        const days = Math.round((new Date(y, 11, 31) - new Date(y, 0, 1)) / 86400000) + 1;
        trendPoints = [];
        for (let i = 0; i < days; i++) {
          const d = new Date(y, 0, 1 + i);
          const key = this._calKey(d);
          trendPoints.push({ key, cnt: dayCount[key] || 0 });
        }
        trendLabels = [];
        for (let m = 0; m < 12; m++) {
          trendLabels.push({ i: Math.round((new Date(y, m, 1) - new Date(y, 0, 1)) / 86400000), text: m + 1 + "月" });
        }
      } else {
        trendPoints = bars.map((b) => ({ key: b.key, cnt: dayCount[b.key] || 0 }));
        trendLabels =
          period === "week"
            ? trendPoints.map((p, i) => ({ i, text: bars[i].label }))
            : trendPoints
                .map((p, i) => ({ i, text: String(i + 1) }))
                .filter(
                  ({ i }) => i === 0 || (i + 1) % 5 === 0 || i === trendPoints.length - 1
                );
      }
      const trendMax = Math.max(1, ...trendPoints.map((p) => p.cnt));
      const trendPeakIdx = trendPoints.reduce(
        (bi, p, i, arr) => (p.cnt > arr[bi].cnt ? i : bi),
        0
      );
      /* 几何与 lumina 落笔时刻完全一致：viewBox 1000×200，上留 22 下留 44 */
      const TW = 1000;
      const TH = 200;
      const padT = 22;
      const padB = 44;
      const plotH = TH - padT - padB;
      const tx = (i) => (trendPoints.length > 1 ? (TW * i) / (trendPoints.length - 1) : TW / 2);
      const ty = (c) => padT + plotH - (plotH * c) / trendMax;
      let tickStep;
      if (trendMax <= 5) tickStep = 1;
      else if (trendMax <= 10) tickStep = 2;
      else tickStep = Math.ceil(trendMax / 5);
      let grid = "";
      for (let v = tickStep; v <= trendMax; v += tickStep) {
        grid += `<line x1="0" y1="${ty(v).toFixed(1)}" x2="${TW}" y2="${ty(v).toFixed(
          1
        )}" stroke="var(--b3-border-color)" stroke-dasharray="4 5" stroke-width="1" opacity="0.55"/>`;
        grid += `<text x="6" y="${(ty(v) - 5).toFixed(1)}" class="north-caltab-stats-axis-text">${v}</text>`;
      }
      /* 与工作台那张「记录趋势」同一条曲线算法 —— 两处不要再各写一套折线 */
      const linePath = this._smoothPath(
        trendPoints.map((p, i) => ({ x: tx(i), y: ty(p.cnt) }))
      );
      const areaPath =
        trendPoints.length > 1
          ? linePath + ` L${TW},${ty(0).toFixed(1)} L0,${ty(0).toFixed(1)} Z`
          : "";
      const tipOf = (p) => escapeHtml(`${p.key} · ${p.cnt} ${unit}`);
      let dots = "";
      /* 点的疏密对齐 lumina 落笔时刻（24 个点间距约 80px）：
         周 / 月逐点都画；年视图 365 点则按密度采样成 ~30 组「命中区+空心点」，
         基线上仍有节奏点，峰值处成对补齐。命中区在可见点之前，
         悬浮命中区时相邻的可见点跟着放大 */
      const dotStride =
        trendPoints.length > 40 ? Math.ceil(trendPoints.length / 30) : 1;
      trendPoints.forEach((p, i) => {
        const isPeak = i === trendPeakIdx && p.cnt > 0;
        const sampled = i % dotStride === 0;
        if (!sampled && !isPeak) return;
        const hitR = trendPoints.length > 40 ? 7 : 10;
        dots += `<circle cx="${tx(i).toFixed(1)}" cy="${ty(p.cnt).toFixed(
          1
        )}" r="${hitR}" fill="transparent" class="north-caltab-stats-hit" data-tip="${tipOf(p)}"/>`;
        dots += `<circle cx="${tx(i).toFixed(1)}" cy="${ty(p.cnt).toFixed(1)}" r="${
          isPeak ? 5 : 3.5
        }" class="north-caltab-stats-dot${
          isPeak ? " is-peak" : ""
        }" data-tip="${tipOf(p)}"/>`;
      });
      /* X 轴标签：首尾贴边改左/右对齐，避免被 viewBox 裁切（lumina 同款处理） */
      const xlabels = trendLabels
        .map(({ i, text }) => {
          const side = i <= 0 ? "start" : i >= trendPoints.length - 1 ? "end" : "middle";
          return `<text x="${tx(i).toFixed(1)}" y="${TH - padB + 22}" text-anchor="${side}" class="north-caltab-stats-axis-text">${text}</text>`;
        })
        .join("");

      /* 峰值三格 + 底部 ✨ 提示条（lumina 落笔时刻同款布局） */
      const pk = trendPoints[trendPeakIdx] || { key: "—", cnt: 0 };
      const pm = String(pk.key).match(/^\d{4}-(\d{2})-(\d{2})$/);
      const peakLabel = pm ? `${+pm[1]}月${+pm[2]}日` : pk.key;
      const peakPct = totalCount > 0 ? ((pk.cnt / totalCount) * 100).toFixed(1) : "0.0";
      const periodName =
        period === "year"
          ? `${anchor.getFullYear()} 年`
          : period === "month"
          ? `${anchor.getFullYear()} 年${anchor.getMonth() + 1} 月`
          : "本周";
      const scopeName = period === "year" ? "全年" : period === "month" ? "当月" : "本周";
      const trendSub = `${periodName}共 ${totalCount} ${unit}`;
      const trendBody =
        totalCount > 0
          ? `<div class="north-caltab-stats-rhythm-head">哪些天是你的记录高峰？</div>
            <div class="north-caltab-stats-peak-row">
                <div class="north-caltab-stats-peak-item"><div class="north-caltab-stats-peak-value">${peakLabel}</div><div class="north-caltab-stats-peak-label">记录高峰</div></div>
                <div class="north-caltab-stats-peak-item"><div class="north-caltab-stats-peak-value">${pk.cnt} 条</div><div class="north-caltab-stats-peak-label">单日峰值</div></div>
                <div class="north-caltab-stats-peak-item"><div class="north-caltab-stats-peak-value">${peakPct}%</div><div class="north-caltab-stats-peak-label">占${scopeName}记录</div></div>
            </div>
            <svg class="north-caltab-stats-trend" viewBox="0 0 ${TW} ${TH}" role="img" aria-label="每日记录走势折线图">
                ${grid}
                <path d="${areaPath}" class="north-caltab-stats-trend-area"/>
                <path d="${linePath}" class="north-caltab-stats-trend-line"/>
                ${dots}
                ${xlabels}
            </svg>
            <div class="north-caltab-stats-rhythm-hint">✨ ${peakLabel} 是你的记录高峰 —— ${periodName}共有 ${pk.cnt} ${unit}诞生于这天，占${scopeName} ${peakPct}%</div>`
          : `<div class="north-caltab-stats-empty">这段周期还没有记录，记下第一条就能看到走势了</div>`;

      /* ==================== 类型分布：环形图 + 胶囊芯片图例 ====================
         基础行数据（页面周期口径），只喂给「周期概览」的类型数卡片；
         真正的环形图区块在下面 —— 它带自己的一套 日/周/月/年 周期切换
         （与「时长统计」同款），两者互不干扰。 */

      /* 卡片区块：区块头左标题、右副题、下有分隔线（后续各区块共用） */
      const section = (title, sub, body) =>
        `<div class="north-caltab-stats-section">
            <div class="north-caltab-stats-header"><span>${title}</span>${
              sub ? `<span class="north-caltab-stats-sub">${sub}</span>` : ""
            }</div>
            ${body}
        </div>`;

      /* ==================== 全年记录热力：1:1 复刻 lumina 贡献图 ==================== */
      const hy = anchor.getFullYear();
      const heatCount = {};
      this._calTabFilteredRecords().forEach((r) => {
        if (!r || !r.date || !r.date.startsWith(hy + "-")) return;
        heatCount[r.date] = (heatCount[r.date] || 0) + 1;
      });
      const yearStart = new Date(hy, 0, 1);
      const gridStart = new Date(yearStart);
      /* 周日起始（1:1 对齐 lumina 贡献图的取周方式） */
      gridStart.setDate(yearStart.getDate() - yearStart.getDay());
      const yearEnd = new Date(hy, 11, 31);
      const weeks = Math.ceil((Math.round((yearEnd - gridStart) / 86400000) + 1) / 7);
      const monthStart = new Array(12).fill(-1);
      const monthEnd = new Array(12).fill(-1);
      let heatCols = "";
      for (let w = 0; w < weeks; w++) {
        let col = "";
        for (let d = 0; d < 7; d++) {
          const dt = new Date(gridStart);
          dt.setDate(gridStart.getDate() + w * 7 + d);
          if (dt.getFullYear() !== hy) {
            col += '<i class="north-caltab-stats-heatcell is-empty"></i>';
            continue;
          }
          const key = this._calKey(dt);
          const c = heatCount[key] || 0;
          /* 固定档位（lumina 同款）：1-2 条 level-2 / 3-4 条 level-3 / 5+ 条 level-4 */
          const lvl = c >= 5 ? " level-4" : c >= 3 ? " level-3" : c >= 1 ? " level-2" : "";
          const mo = dt.getMonth();
          if (monthStart[mo] === -1) monthStart[mo] = w;
          monthEnd[mo] = w;
          col += `<i class="north-caltab-stats-heatcell${lvl}" data-tip="${escapeHtml(key + " · " + (c > 0 ? `${c} ${unit}` : "暂无"))}"></i>`;
        }
        heatCols += `<div class="north-caltab-stats-heatcol">${col}</div>`;
      }
      const monthNames = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
      const heatMonths = monthNames
        .map((name, m) => {
          if (monthStart[m] === -1) return "";
          const mid = (monthStart[m] + monthEnd[m]) / 2;
          const left = (((mid + 0.5) / weeks) * 100).toFixed(2) + "%";
          return `<span class="north-caltab-stats-heatmonth" style="left:${left}">${name}</span>`;
        })
        .join("");
      const heatBody = `<div class="north-caltab-stats-heat">
            <div class="north-caltab-stats-heatcols">${heatCols}</div>
            <div class="north-caltab-stats-heatmonths">${heatMonths}</div>
        </div>`;
      /* 热力图不带区块头（标题/副题隐藏），与 lumina 贡献图区块一致：卡片内直接是格子 */
      const heatSection = `<div class="north-caltab-stats-section">${heatBody}</div>`;

      /* ==================== 每日记录：目标月逐日轨道柱（lumina 同款） ====================
         看哪个月：统计年份是当年就看当月，否则看该年记录最多的一个月。
         纯展示不可点，悬浮气泡显示当天条数。 */
      const dailyYear = anchor.getFullYear();
      const dailyYearDayCount = {};
      this._calTabFilteredRecords().forEach((r) => {
        if (!r || !r.date || !r.date.startsWith(dailyYear + "-")) return;
        dailyYearDayCount[r.date] = (dailyYearDayCount[r.date] || 0) + 1;
      });
      let dailyMonth;
      if (dailyYear === now.getFullYear()) {
        dailyMonth = now.getMonth();
      } else {
        const monthTotals = new Array(12).fill(0);
        Object.keys(dailyYearDayCount).forEach((k) => {
          monthTotals[+k.split("-")[1] - 1] += dailyYearDayCount[k];
        });
        dailyMonth = 0;
        monthTotals.forEach((c, i) => {
          if (c > monthTotals[dailyMonth]) dailyMonth = i;
        });
      }
      const daysInDailyMonth = new Date(dailyYear, dailyMonth + 1, 0).getDate();
      const dailyMonthName = `${dailyYear}-${pad2(dailyMonth + 1)}`;
      const dailyCounts = Array.from({ length: daysInDailyMonth }, (_, i) => {
        return dailyYearDayCount[`${dailyYear}-${pad2(dailyMonth + 1)}-${pad2(i + 1)}`] || 0;
      });
      const dailyTotal = dailyCounts.reduce((a, b) => a + b, 0);
      const dailyMax = Math.max(0, ...dailyCounts);
      const dailyBars = dailyCounts
        .map((cnt, i) => {
          const day = i + 1;
          const pct = dailyMax > 0 ? Math.round((cnt / dailyMax) * 100) : 0;
          return `<div class="north-caltab-stats-dbar" data-tip="${escapeHtml(
            `${dailyMonthName}-${pad2(day)}: ${cnt} ${unit}`
          )}">
                <div class="north-caltab-stats-dbar-track"><i class="north-caltab-stats-dbar-fill" style="height:${pct}%"></i></div>
                <span class="north-caltab-stats-dbar-count">${cnt > 0 ? cnt : "0"}</span>
                <span class="north-caltab-stats-dbar-label">${day}日</span>
            </div>`;
        })
        .join("");
      const dailySection = section(
        `每日记录 — ${dailyMonthName}`,
        `${dailyMonthName} 共 ${dailyTotal} ${unit}`,
        `<div class="north-caltab-stats-dbars">${dailyBars}</div>`
      );

      /* ==================== 统计明细：类型 × 月份矩阵（lumina 同款） ====================
         行=类型（无类型的归到「(无类型)」置底）、列=12 个月 + 总计列，
         单元格「占比% + 条数」并列（占比按全年总数算），空格画「-」，
         tfoot 一行「总计」。年内没有记录时整个区块不渲染。 */
      const NO_TYPE = "(无类型)";
      const unitShort = unit.replace(/记录$|文档$/, "");
      const detailMap = {};
      let detailYearTotal = 0;
      this._calTabFilteredRecords().forEach((r) => {
        if (!r || !r.date || !r.date.startsWith(hy + "-")) return;
        const t = ((r.type || "").trim() || NO_TYPE);
        const m = +r.date.substring(5, 7) - 1;
        if (!(m >= 0 && m <= 11)) return;
        if (!detailMap[t]) detailMap[t] = new Array(12).fill(0);
        detailMap[t][m]++;
        detailYearTotal++;
      });
      const detailNames = Object.keys(detailMap)
        .sort((a, b) => {
          if (a === NO_TYPE) return 1;
          if (b === NO_TYPE) return -1;
          return a.localeCompare(b, "zh-CN");
        })
        .map((name) => ({
          name,
          months: detailMap[name],
          total: detailMap[name].reduce((a, b) => a + b, 0),
        }));
      const detailCell = (cnt) => {
        if (!cnt) return '<span class="north-caltab-stats-dcell-empty">-</span>';
        const pct = detailYearTotal > 0 ? ((cnt / detailYearTotal) * 100).toFixed(1) : "0.0";
        return `<div class="north-caltab-stats-dval"><span class="north-caltab-stats-dval-pct">${pct}%</span><span class="north-caltab-stats-dval-count">${cnt}${unitShort}</span></div>`;
      };
      const detailRows = detailNames
        .map(
          (row) => `<tr>
                <td class="north-caltab-stats-dcell-type" ${row.name === NO_TYPE ? "" : `style="color:${this._colorOf(row.name) || DEFAULT_TYPE_COLOR}"`}>${escapeHtml(row.name)}</td>
                <td class="north-caltab-stats-dcell-total">${detailCell(row.total)}</td>
                ${row.months.map((cnt) => `<td class="north-caltab-stats-dcell-day">${detailCell(cnt)}</td>`).join("")}
            </tr>`
        )
        .join("");
      const detailSection =
        detailYearTotal > 0
          ? section(
              "统计明细",
              `${hy} 年共 ${detailYearTotal}${unitShort}`,
              `<div class="north-caltab-stats-dtable-wrap">
                <table class="north-caltab-stats-dtable">
                    <thead>
                        <tr>
                            <th class="north-caltab-stats-dth-type">类型</th>
                            <th class="north-caltab-stats-dth-total">总计</th>
                            ${Array.from({ length: 12 }, (_, m) => `<th class="north-caltab-stats-dth-month">${m + 1}月</th>`).join("")}
                        </tr>
                    </thead>
                    <tbody>${detailRows}</tbody>
                    <tfoot>
                        <tr>
                            <td class="north-caltab-stats-dcell-type north-caltab-stats-dcell-total-row">总计</td>
                            <td class="north-caltab-stats-dcell-total north-caltab-stats-dcell-total-row">
                                <div class="north-caltab-stats-dval"><span class="north-caltab-stats-dval-count">${detailYearTotal}${unitShort}</span></div>
                            </td>
                            ${Array.from({ length: 12 }, (_, m) => {
                              const mt = detailNames.reduce((s, row) => s + row.months[m], 0);
                              return `<td class="north-caltab-stats-dcell-day north-caltab-stats-dcell-total-row">${
                                mt > 0 ? `<div class="north-caltab-stats-dval"><span class="north-caltab-stats-dval-count">${mt}${unitShort}</span></div>` : '<span class="north-caltab-stats-dcell-empty">-</span>'
                              }</td>`;
                            }).join("")}
                        </tr>
                    </tfoot>
                </table>
            </div>`
            )
          : "";

      /* ==================== 周期概览：数字卡网格 ==================== */
      const periodDays = Math.max(
        1,
        Math.round((end.getTime() - start.getTime()) / 86400000) + 1
      );
      let peakKey = "";
      let peakCnt = 0;
      Object.keys(dayCount).forEach((k) => {
        if (dayCount[k] > peakCnt) {
          peakCnt = dayCount[k];
          peakKey = k;
        }
      });
      /* 最长连续记录天数：日期键排序后找最长的逐日连号（跨夏令时用日差取整判连） */
      let streak = 0;
      let bestStreak = 0;
      let prevMs = 0;
      Object.keys(dayCount)
        .sort()
        .forEach((k) => {
          const ms = new Date(k + "T00:00:00").getTime();
          streak = prevMs && Math.round((ms - prevMs) / 86400000) === 1 ? streak + 1 : 1;
          if (streak > bestStreak) bestStreak = streak;
          prevMs = ms;
        });
      const cards = [
        [String(totalCount), "记录" + (unit === "篇文档" ? "文档" : "次数")],
        [String(uniqueDays), "有记录天数"],
        [(totalCount / periodDays).toFixed(1), "日均"],
        [String(peakCnt), "单日最多"],
        [String(typeRows.length), "类型数"],
        [String(bestStreak), "连续天数"],
      ]
        .map(
          ([v, lab]) =>
            `<div class="north-caltab-stats-cell"><div class="north-caltab-stats-num">${v}</div><div class="north-caltab-stats-lab">${lab}</div></div>`
        )
        .join("");

      /* 「时长统计」这一段**不在这里出**：工作台原本就有一张「类型时长汇总」，
         两张说的是同一件事（各类型累计多久）。合并时只留工作台那张 —— 它多一档
         「近一年」（正好等于页面那段滚动一年），跟着顶栏翻页一起动；
         而这里这张用的是自己独立的锚点，合并后会与顶栏脱节。
         所以时长口径的渲染统一在 _buildHabitBoardHtml 那一侧。 */

      /* ==================== 类型分布：环形图 + 芯片图例（自配周期） ====================
         与「时长统计」同款局部周期（日 / 周 / 月 / 年，切换时锚点回到今天，
         翻页箭头只挪自己的锚点）。环形图在**上**（更大、居中），扇区按条数占比
         切分、用类型自身配色，中心放总数；芯片图例铺满**下方**，右侧直接标
         占比%，条数与用时进悬停气泡 —— 一份数据两处展示，不另起口径。 */
      if (!this._calTabTypePeriod) this._calTabTypePeriod = "month";
      if (!(this._calTabTypeAnchor instanceof Date)) this._calTabTypeAnchor = new Date();
      const typePeriod = this._calTabTypePeriod;
      const typeWindow = this._computeLifeLogDockPeriod(typePeriod, this._calTabTypeAnchor);
      const typeStats = this._statsTypeDurations(
        this._filterLifeLogDockByRange(
          this._calTabFilteredRecords(),
          typeWindow.start,
          typeWindow.end
        )
      );
      const typePieRows = Array.from(typeStats.counts.keys())
        .map((name) => ({
          name,
          cnt: typeStats.counts.get(name) || 0,
          min: typeStats.minutes.get(name) || 0,
          color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
        }))
        .sort((a, b) => b.cnt - a.cnt);
      const typeTotalCnt = typePieRows.reduce((s, t) => s + t.cnt, 0);
      /* 环形几何：stroke-dasharray 画弧 —— 每段弧长 = 占比 × 周长（再扣 2px 缝），
         dashoffset 依次前移累出首尾相接；rotate(-90) 让 0% 从顶部起，
         只有 1 个类型时不留缝（一整圈就是一个颜色）。 */
      const DONUT_S = 120;
      const DONUT_C = DONUT_S / 2;
      const DONUT_R = 44;
      const DONUT_CIRC = 2 * Math.PI * DONUT_R;
      const DONUT_GAP = typePieRows.length > 1 ? 2 : 0;
      let donutAcc = 0;
      const donutSegs = typePieRows
        .map((t) => {
          const frac = typeTotalCnt > 0 ? t.cnt / typeTotalCnt : 0;
          const len = Math.max(0, frac * DONUT_CIRC - DONUT_GAP);
          const seg = `<circle cx="${DONUT_C}" cy="${DONUT_C}" r="${DONUT_R}" fill="none" stroke="${
            t.color
          }" stroke-width="16" stroke-dasharray="${len.toFixed(2)} ${(
            DONUT_CIRC - len
          ).toFixed(2)}" stroke-dashoffset="${(-donutAcc).toFixed(
            2
          )}" class="north-caltab-stats-donut-seg" data-tip="${escapeHtml(
            `${t.name} · ${t.cnt} ${unit} · ${(frac * 100).toFixed(1)}% · 用时 ${this._fmtStatsDur(t.min)}`
          )}"></circle>`;
          donutAcc += frac * DONUT_CIRC;
          return seg;
        })
        .join("");
      const donutHtml = `<div class="north-caltab-stats-donut">
            <svg viewBox="0 0 ${DONUT_S} ${DONUT_S}" role="img" aria-label="类型占比环形图">
                <g transform="rotate(-90 ${DONUT_C} ${DONUT_C})">${donutSegs}</g>
            </svg>
            <div class="north-caltab-stats-donut-center"><b>${typeTotalCnt}</b><span>${
              unitShort || unit
            }</span></div>
        </div>`;
      const typeChipsHtml = typePieRows
        .map((t) => {
          const pct = typeTotalCnt > 0 ? ((t.cnt / typeTotalCnt) * 100).toFixed(1) : "0.0";
          return `<div class="north-caltab-stats-chip" data-tip="${escapeHtml(
            `${t.name} · ${t.cnt} ${unit} · 用时 ${this._fmtStatsDur(t.min)}`
          )}">
                <i class="north-caltab-stats-chip-dot" style="background:${t.color}"></i>
                <span class="north-caltab-stats-chip-name">${escapeHtml(t.name)}</span>
                <span class="north-caltab-stats-chip-val">${pct}%</span>
            </div>`;
        })
        .join("");
      const typePeriodNames = { day: "日", week: "周", month: "月", year: "年" };
      const typePrevTips = { day: "前一天", week: "上一周", month: "上个月", year: "上一年" };
      const typeNextTips = { day: "后一天", week: "下一周", month: "下个月", year: "下一年" };
      const typeSection = `<div class="north-caltab-stats-section">
            <div class="north-caltab-stats-header north-caltab-stats-header-dur">
                <span>类型分布</span>
                <div class="north-caltab-stats-durhead">
                    <div class="north-caltab-segments north-caltab-stats-durperiods">
                        ${["day", "week", "month", "year"]
                          .map(
                            (p) =>
                              `<button class="${typePeriod === p ? "active" : ""}" data-caltab-typeperiod="${p}">${typePeriodNames[p]}</button>`
                          )
                          .join("")}
                    </div>
                    <div class="north-caltab-stats-durnav">
                        <button class="north-caltab-stats-durnavbtn" data-caltab-typenav="prev" data-tip="${typePrevTips[typePeriod]}"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconLeft"></use></svg></button>
                        <span class="north-caltab-stats-durlabel">${typeWindow.label}</span>
                        <button class="north-caltab-stats-durnavbtn" data-caltab-typenav="next" data-tip="${typeNextTips[typePeriod]}"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconRight"></use></svg></button>
                    </div>
                    <span class="north-caltab-stats-sub">合计 ${typeTotalCnt}${unitShort}</span>
                </div>
            </div>
            ${
              typePieRows.length
                ? `<div class="north-caltab-stats-typedist">${donutHtml}<div class="north-caltab-stats-chips">${typeChipsHtml}</div></div>`
                : `<div class="north-caltab-stats-empty">这段周期还没有带类型的记录</div>`
            }
        </div>`;

      /* ==================== 交付各区块 ====================
         每块都是**自成一体的 HTML 片段**，宿主直接铺进页面即可（顺序由宿主定）。
         周期不由这里出：顶栏的「今天 / 翻页箭头」按 _calTabStatsPeriod 挪锚点，
         块内另有各自的小周期 pill（时长统计 / 类型分布）。 */
      return {
        cards: `<div class="north-caltab-stats-grid">${cards}</div>`,
        heatSection,
        dailySection,
        distSection: section(
          distTitle,
          `共 ${totalCount} ${unit}`,
          `<div class="north-caltab-stats-bars${distMods}">${barsHtml}</div>`
        ),
        detailSection,
        trendSection: section("每日走势", trendSub, trendBody),
        typeSection,
      };
    }
    /* 时间轴视图（周 / 三日 / 日）摆块的三步走：
       ① _parseCalTimelineRecords —— 解析、排序，并按当前时间计算模式算出真实起止；
       ② _calTimelineLayout —— 按各天记录估出「弹性小时高」：本插件偏记录，
          密集时段几分钟一条，块又保底 22px 高，固定 40px/小时必然叠字。
          哪个小时装不下就把那个小时撑高（全部列共享一套小时高，刻度列的
          标签才始终对得上线）；空旷时段维持 40px，看起来与普通日历无异。
          估高按真实几何迭代收敛，保证与 ③ 用同一份几何（细节见函数注释）。
       ③ _buildCalendarTimelineEvents —— 块按时间比例定位、按均匀尺度取高，
          与上一块贴上时只后退到刚好不叠的位置：拥挤的记录上下排开，
          永不互相压字，也不会因为小时被撑高而整体往下漂。 */

    /* 给「同一天」的记录按当前时间计算模式算出真实起止（分钟）。
       入参 sorted 必须是已按时间升序的 [{ rec, range }]，range 来自 _parseTimeRange。
       返回等长的 [{ start, end, hasRange, dur }]：
         hasRange false —— 没有参照的那条：当天首条（结束模式）/ 当天末条（开始模式）/
                           类型是「起点」的那条。start === end，块高交给渲染层的
                           保底去兜；文案不写成区间，只写节点时间；
         dur            —— 真正计入时长口径的分钟数，hasRange false 时为 0：
                           首末条本来就不知道它持续了多久，宁可不计，
                           也不编一个 30 分钟进去 —— 编出来的数字会顺着
                           链条污染下一条的起点，跟 Dock 时间线的口径就岔开了。
                           （同理，start/end 也不再给假跨度，见下面 solo() 的注释。）
       参照的那条一律取它的**节点时间**（range.start），不取它算出来的起止 ——
       记录自己写明区间（08:30 - 09:30）时，无论选哪个模式都直接采用，不再按模式推。

       类型口径（_typeStatRole）在这之上再收一层，两条规矩：
         ① 「只记录」整条退出统计链 —— 邻居不算它、它也不吃间隔，
            链接关系只在剩下那串上连（所以摘掉它之后，上一条会直接接到下一条）；
         ② 「起点」是断点 —— 穿过它的那段间隔不算（结束模式里那段归它自己，
            开始模式里那段归它的前一条），但它自己照样是下一段的端点。
       两条合起来正好对上用户的两个场景：
         「任务1 / 喝水 / 任务2」把喝水设成只记录 → 任务2 直接算 任务1 → 任务2；
         「… / 11:00 学习结束 / 13:00 起点 / 15:00 学习结束」把那个类型设成起点
         → 中午那 2 小时不落进任何一条，下午从 13:00 重新起算。 */
    _resolveDayRanges(sorted) {
      const mode = this._timeCalcMode();
      /* 记录对象挂在哪个键上，两个调用方各写各的（_statsTypeDurations 用 rec、
         _calDayRows / _parseCalTimelineRecords 用 record），这里两个都认 ——
         只认一个的话，另一半视图会静默全部按「普通」算，看不出错但结果不对 */
      const roles = sorted.map((x) => {
        const rec = x && (x.rec || x.record);
        return this._typeStatRole(rec && rec.type);
      });
      /* 摘出「只记录」之后的参与链（存的是 sorted 里的下标，保持原有先后） */
      const chain = [];
      roles.forEach((r, i) => {
        if (r !== "off") chain.push(i);
      });
      /* 没有参照的那条（当天首条 / 起点 / 只记录）：只写自己的节点时间，
         **不给任何假跨度** —— 块的最小高度由渲染层的 WEEK_MIN_BLOCK_H 保底。
         早先这里是 `end = anchorMin + WEEK_DEFAULT_MIN(30分)`，本意是「给块一个
         最小高度」；但块高是「时长 × 每小时像素」算出来的，缩放会把它一起放大：
         小时高调到 240px 时，这条假跨度就是一块 120px 高的大色块，而且它还会
         把下一条挤开（顺序摆 + 最小间距），被挤开的偏移再顺着链条传下去 ——
         实测 11:03 那条的块底因此比它的结束时刻低了 14 分钟，
         用户看到的就是「明明 11:03，怎么占掉 11–12 一大块」。
         改成长度 0 之后：块高 = 保底 22px，不再随时长缩放，也不再挤别人。 */
      const solo = (anchorMin) => ({
        start: anchorMin,
        end: anchorMin,
        hasRange: false,
        dur: 0,
      });
      const out = sorted.map(() => null);
      chain.forEach((idx, k) => {
        const x = sorted[idx];
        const anchor = x.range.start;
        /* 自己写明的区间：任何模式下都照用 —— 用户手写的起止就是他的意思，
           插件不再替他推。这段只对**进了统计链**的记录有效：「只记录」的类型
           压根走不到这里（上面已经摘掉），它标的就是「不计入」，
           哪怕手写了起止也不计 —— 不然「时长统计」里又冒出它的用时，
           跟这个开关的字面意思就打架了。 */
        if (x.range.end !== null) {
          out[idx] = {
            start: anchor,
            end: x.range.end,
            hasRange: true,
            dur: x.range.end - anchor,
          };
          return;
        }
        const nextIdx = k + 1 < chain.length ? chain[k + 1] : -1;
        const prevIdx = k > 0 ? chain[k - 1] : -1;
        if (mode === "start") {
          /* 下一条是「起点」：本条到它那一段被断点截掉，本条只写节点时间。
             起点自己是这一段的前端点，照常从它起算（它的下一轮会算出来） */
          if (nextIdx < 0 || roles[nextIdx] === "anchor") {
            out[idx] = solo(anchor);
            return;
          }
        } else {
          /* 本条就是「起点」：跨过它的那一段（前一条 → 本条）不算。
             它仍然是后面那一条的参照，所以终点时间照给 */
          if (prevIdx < 0 || roles[idx] === "anchor") {
            out[idx] = solo(anchor);
            return;
          }
        }
        const start = mode === "start" ? anchor : sorted[prevIdx].range.start;
        let end = mode === "start" ? sorted[nextIdx].range.start : anchor;
        /* 起点被写死的区间顶到后面时（如 08:00 - 11:00 之后又记了 10:00），
           给 1 分钟跨度让块站得住；节点时间本身永远不动 */
        if (end <= start) end = start + 1;
        out[idx] = { start, end, hasRange: true, dur: end - start };
      });
      /* 「只记录」那几条也要有块占位：只写节点时间，不计时长 */
      return sorted.map((x, i) => out[i] || solo(x.range.start));
    }

    /* 解析一天的记录为 { record, range, start, end, hasRange, dur }，时间非法的丢弃。
       start / end 是展示与摆块真正用的起止，dur 是计入时长口径的分钟数
       （三者都由 _resolveDayRanges 按「时间计算模式」算出）；
       range.start 始终是记录里那个节点时间本身，只写节点时间时用它。 */
    _parseCalTimelineRecords(records) {
      const list = (records || [])
        .map((r) => ({ record: r, range: this._parseTimeRange(r.time) }))
        .filter((x) => x.range)
        .sort((a, b) => a.range.start - b.range.start);
      const ranges = this._resolveDayRanges(list);
      return list.map((x, i) => Object.assign({}, x, ranges[i]));
    }

    /* 估各小时需要多高，让「起始落在本小时的记录」都留在本小时的刻度带里。
       为什么必须弹性：记录工具常常几分钟一条，块又保底 22px 高，固定 40px/小时
       按时间比例硬摆必然叠字；而撑高某个小时又会让它下面的块整体下移 ——
       所以撑多高必须与摆块用**同一份几何**算出来，否则块与刻度线越差越远。

       按小时**顺序**解，每小时内部迭代到自洽（不是全局迭代几轮）：小时 h 的
       需求只取决于 cum[h]（前面已定稿）与本小时的高度，定完 h 再算 h+1 就是
       精确解，不靠轮数去逼近。

       每小时的需求归到「块**起始**所在的小时」上 —— 这是本函数的关键。
       旧实现把需求记在「块底落在的小时」上：块一旦被上面的密集记录推得越过
       小时线，撑高的就变成了下一小时，越界的块反而永远拉不回来。
       用户反馈的「8:40 的记录跑到 9-10 区间」就是这条。
       另外分两种情况：
         · 块在时间上本来就跨出本小时（如 09:41 → 11:03）→ 只要求它的**起始**
           落在带内（这种块按定义就跨带，不能要求整块塞进一小时）；
         · 块按时间算属于本小时 → 要求**整块**落在带内。
       少了这条区分，长块会把它的起始小时撑到几十倍高。

       撑高有上限（TL_HOUR_MAX_RATIO）：记录全挤在一小时最后一分钟时，
       「整堆塞进本小时」的方程会发散（分母趋零），超过上限就停手、让那一小时
       溢出 —— 用「能看的视图」换极端情况下的严格贴合。把小时高调大时上限按
       倍率同步放大，所以真遇到这种数据，放大就能压住。 */
    _calTimelineLayout(parsedByDate, days) {
      const base = this._tlBaseH();
      const dayLists = days
        .map((d) => parsedByDate[this._calKey(d)] || [])
        .filter((parsed) => parsed.length);

      /* 块的展示高度：**跟着本小时的最终高度走**（时长 × 该小时 px/小时），
         与摆块处（_buildCalendarTimelineEvents）同一个口径。
         ------------------------------------------------------------------
         早先这里是「时长 × 基准」，理由是「撑高只负责腾出行距、不改变块的
         高矮」。但位置是按撑高后的尺度摊开的 —— 位置用 hourH、高度用 base，
         两把尺子不一样，撑高越多差得越多：
           · 实测 2026-10-08 的 11:41（时长 38 分）：11 点被撑到 79px/小时，
             这 38 分在画布上摊成 50px，块本身却只有 22px（保底）→
             块底到下一块块顶之间露出 26px 空隙；
           · 用户看到的就是「明明是连续记录，中间为什么空一块」。
         改成同一把尺子之后：块的**块顶 = 起始时刻、块底 = 结束时刻**，
         相邻记录自然首尾相接（只留 WEEK_EVENT_GAP 那道 2px 细缝），
         视觉宽度与时间宽度一致 —— 这才是时间轴该有的读法。
         注意块高必须用**本小时**的 hourH：跨小时的块按定义会横穿两个不同
         尺度的带（弹性小时本来就不保证跨带等比），这里取起始小时那把尺，
         与渲染层「按 yOf 几何取高」在起始带内是同一个结果。
         ⚠️ 高度随 hourH 等比放大**不会**让方程发散：链尾块顶的斜率只有
         p/60（保底高度不随尺度变、时长项在链条里前后抵消，推导见下面
         needH 那段），仍然收敛。 */
      /* 块起始落在哪一小时 */
      const hourOf = (min) => Math.max(0, Math.min(23, Math.floor(min / 60)));

      const hourH = new Array(24).fill(base);
      /* 各天「上一小时最后一块」的**惰性**记录 { top, end }，逐小时往下接力
         （周 / 三日视图多天共用同一套小时高，所以按天各记一份）。
         ------------------------------------------------------------------
         为什么不直接存算好的块底（像素）：跨小时那条的块底 = yOf(它的结束时刻)，
         而那个结束时刻往往就落在**正在解的这一小时**里 —— 存成数字就等于把
         「上一遍的旧高度」固化下来，每个小时交界处都会少算一个 WEEK_EVENT_GAP
         的推进量，块顶比带底多出 1～2px（用户看到的是「差一点点就出界」）。
         存 { top, end } 之后，接力时用**当前这轮的 hourH** 现算，与渲染层
         完全同源。 */
      const dayPrev = dayLists.map(() => null);

      for (let h = 0; h < 24; h++) {
        let cumH = 0;
        for (let k = 0; k < h; k++) cumH += hourH[k];
        /* 块底：与渲染层同一式 —— 保底高度优先，否则落到真正的结束时刻
           （= max(top + MIN, yOf(end))，正是 _buildCalendarTimelineEvents 里
           top + height 的展开）。链上必须用**同一个式子**接力，否则块的可用
           空间会算错：块高改用本小时的尺子之后，若这里还按「时长 × 基准」
           估底，跨小时那条的块底会被高估，把下一小时白白撑大
           （实测 9 点从 24px 虚涨到 125px，全天跟着变高）。

           式里的 yOf 是下面这把**临时尺子 yOfP**：算第 h 小时时，前面几小时
           已定稿、第 h 小时正在解、后面的还停在基准值上 —— 就按这份「半成品」
           拼接（每轮迭代开头重建一次累积和，所以调用是 O(1)）。
           首尾相接的记录（插件写出来的全是这种）只用到本小时的几何，因此
           与最终几何逐像素一致；只有手写重叠区间那种自相矛盾的数据才会碰到
           后面小时的临时值，那类数据由下面的 frozen 把撑高需求冻住。 */
        let cumP = new Array(25).fill(0);
        const yOfP = (min) => {
          const hh = Math.max(0, Math.min(23, Math.floor(min / 60)));
          return cumP[hh] + ((min - hh * 60) / 60) * hourH[hh];
        };
        const blockBottom = (x, top) =>
          Math.max(top + WEEK_MIN_BLOCK_H, yOfP(x.end));
        /* 惰性接力的求值：上一小时最后一块的块底。还没有上一块时给 −GAP ——
           配合调用处的「+ WEEK_EVENT_GAP」，第一块的下限正好是 0（不回退）。 */
        const prevBottomOf = (cell) =>
          cell
            ? Math.max(cell.top + WEEK_MIN_BLOCK_H, yOfP(cell.end))
            : -WEEK_EVENT_GAP;
        /* 小时内迭代到自洽：撑高会把本小时的块再往下推，所以「需要多高」是
           自身高度 h 的函数，写成 h ← max(base, ⌈need(h)⌉)。need 单调不减、
           斜率 = 本小时最靠后的那个块起始偏移（<1，因为起始一定在本小时内），
           所以这是个收敛的不动点，单调上爬、不会来回摆 —— 但**收敛速度取决于
           斜率**：块全挤在本小时最后一分钟时斜率趋近 1，要几十轮才逼近。
           旧实现写死 10 轮，遇到「一小时里十几个每分钟一条」就停在中途
           （实测 base=120 时停在 1415px，而真解是 1457px），最后一条溢出带外
           18px —— 用户看到的「记录不在所属区间」就是这么来的。
           这里给足轮数并在值不再变化时立刻 break：绝大多数小时的块起始在
           整点附近（斜率小），一轮就定死，只有真正密集的小时才多跑几轮。
           上限仍然保留：斜率再大也越不过 TL_HOUR_MAX_RATIO 倍基准，
           真到那一步就停手、让那一小时溢出，靠放大（Ctrl+滚轮）去压。

           ★ 判据只取**块顶**：needH = max(top − cumH + 1)。
           ------------------------------------------------------------------
           旧实现多问一句「不跨小时的块，整块也要在带内」—— 那是「块高不随
           尺度变」时代的规矩。块高改成跟着本小时的尺子走之后，这条要求**在
           数学上无解**：一小时被记录填满时（如 09:00–10:00 每 10 分钟一条），
           每条块高正好等于自己的时长，六条加起来正好占满一小时，可块与块之间
           还要留 WEEK_EVENT_GAP —— 内容总高必然比 hourH 多出几条缝隙，
           于是 needH 恒等于 hourH + 缝隙，迭代每轮涨一点、永远追不上，
           直接顶到 TL_HOUR_MAX_RATIO，普普通通的一天会被撑成巨型方块。
           而块底本来就不必受带约束：块底落在**它真正的结束时刻**上，
           跨小时的记录（08:46 → 09:41）按定义就该横穿两条刻度带 ——
           那正是「时间范围显示精准」想要的效果。
           用户读时间轴看的是**块顶**（记录的时刻），所以「块顶必须在自己的
           带内」才是要守的不变量；块底交给时刻表的几何去决定。
           斜率仍然 < 1：链条里 top = max(yOf(start), prevBottom + GAP)，
           而 prevBottom 只有两项 —— 保底项（斜率 0）与「结束时刻」（斜率
           p_end/60，p_end < 60，因为 end 落在本小时内），取 max 后上界是
           max(p_first, p_end)/60 < 1。跨小时的「结束时刻」也按**当前这一轮的**
           几何现算（见上方 dayPrev 的惰性记录），不会带回旧值、不贡献额外斜率。
           若某条记录被下推到「yOf(end) − top < MIN」，块底会越过结束时刻，
           但越过的量恒 ≤ MIN，读者看不出；这是保底高度换可读性的既定取舍。 */
        for (let round = 0; round < TL_SOLVE_ROUNDS; round++) {
          for (let k = 0; k < 24; k++) cumP[k + 1] = cumP[k] + hourH[k];
          let needH = base;
          dayLists.forEach((parsed, di) => {
            let prevBottom = prevBottomOf(dayPrev[di]);
            /* 本小时内的「计数器冻结」标志，见下面 frozen 的说明 */
            let frozen = false;
            for (const x of parsed) {
              const hx = hourOf(x.start);
              if (hx < h) continue;
              if (hx > h) break; /* 已按 start 升序，后面的都不属于本小时 */
              const top = Math.max(
                cumH + ((x.start - h * 60) / 60) * hourH[h],
                prevBottom + WEEK_EVENT_GAP
              );
              const minBottom = top + WEEK_MIN_BLOCK_H;
              prevBottom = blockBottom(x, top);
              if (!frozen) needH = Math.max(needH, top - cumH + 1);
              /* ★ 冻结本小时的撑高需求。
                 触发条件：块底由**「结束时刻」**决定（不是保底），而且这个结束
                 时刻已经到/越过本小时的带底。这时它是「钉死在带底之下」的：
                 yOf(end) 里含一整个 hourH[h]，把它传给下一条 → 需求变成
                 hourH + 常数、斜率恰好 1，撑高永远追不上，一路爬到闸门上限
                 （实测「09:00 - 10:00」手写区间之后又记一条，9 点被撑到 424px）。
                 这种数据的本质是**重叠**：两条记录的区间压在同一个小时里，
                 一条必然要被堆到带外，撑高救不了 —— 那就不再拿它去撑。
                 首尾相接的正常记录触发不到：跨带的块后面那条的 start 已经在
                 下一个小时里，本小时已经没有后续块可冻了。 */
              if (x.end >= (h + 1) * 60 && prevBottom > minBottom + 0.5) frozen = true;
            }
          });
          const next = Math.min(
            base * TL_HOUR_MAX_RATIO,
            Math.max(base, Math.ceil(needH))
          );
          if (next === hourH[h]) break;
          hourH[h] = next;
        }
        /* 本小时定稿：接力给下一小时。
           **只记「最后一块是谁」（top / end），不记算好的像素** —— 下一小时在
           迭代时用当时的 hourH 现算它的块底，与渲染层同源（见 dayPrev 的说明） */
        dayLists.forEach((parsed, di) => {
          let cell = dayPrev[di];
          let prevBottom = prevBottomOf(cell);
          for (const x of parsed) {
            const hx = hourOf(x.start);
            if (hx < h) continue;
            if (hx > h) break;
            const top = Math.max(
              cumH + ((x.start - h * 60) / 60) * hourH[h],
              prevBottom + WEEK_EVENT_GAP
            );
            prevBottom = blockBottom(x, top);
            cell = { top, end: x.end };
          }
          dayPrev[di] = cell;
        });
      }

      const cum = [0];
      for (let h = 0; h < 24; h++) cum.push(cum[h] + hourH[h]);
      /* 分钟 → 该视图里的纵向像素。各列与刻度都用它，整体只有这一份几何 */
      const yOf = (min) => {
        const h = Math.max(0, Math.min(23, Math.floor(min / 60)));
        return cum[h] + ((min - h * 60) / 60) * hourH[h];
      };
      return { hourH, cum, total: cum[24], yOf };
    }

    /* 把一天的记录换算成时间轴上的块，返回 HTML 字符串数组。
       块的起止直接取 _resolveDayRanges 按「时间计算模式」算出的 start / end ——
       结束模式下块从当天上一条延伸到本条，开始模式下从本条延伸到下一条，
       块在图上的位置本身就表达了这个模式。
       两头没有参照的那条（hasRange 为 false）只有节点时间可写，
       给一个最小高度（那段时间本来就没有数据）。
       top / height 在 JS 里算好写进 style：高度还得反过来决定时间行怎么摆，
       这件事 CSS 做不到（矮块里的两行会被裁掉半行）。 */
    _buildCalendarTimelineEvents(parsed, layout) {
      const yOf = layout.yOf;
      /* 顺序摆 + 最小间距：上一块的块底就是下一块的近端下限，
         挤在一起的记录（如 12:39 / 12:40 各一条）依次往下排，不再叠字 */
      let prevBottom = -WEEK_EVENT_GAP;
      return parsed.map((x) => {
        const top = Math.max(yOf(x.start), prevBottom + WEEK_EVENT_GAP);
        /* 块高 = **它在时间轴上真正占的那一段**：块顶落在起始时刻、块底落在
           结束时刻，高度就是两者在这份几何里的距离。位置与高度用同一把尺子
           （yOf 差值），视觉宽度 = 时间宽度。
           ------------------------------------------------------------------
           早先这里按「时长 × 基准 px/小时」取高（理由：撑高只负责腾行距），
           可位置是按撑高后的 hourH 摊开的 —— 两把尺子不一致，撑高越多差越多：
           实测 2026-10-08 的 11:41（时长 38 分）在 base 24 下，位置摊成 50px、
           块高只有 22px（保底），与下一条之间露出 **26px 空隙**；用户看到的
           就是「明明是连续记录，中间为什么空一块」。同一把尺子之后，相邻记录
           自然首尾相接（只留 WEEK_EVENT_GAP 那道 2px 细缝）。
           「不越过自己的结束时刻」这条约束因此变成**自动成立**的：
           height = yOf(end) − top ≤ yOf(end) − yOf(start)，块底顶多落在
           真正的结束时刻上（被下推时更早就收住）。
           下限 WEEK_MIN_BLOCK_H：再挤也得看得见、放得下一行字。极短的记录
           （或已被上面推下来、剩余空间不足 MIN 的）会越过结束时刻，
           但**越过量恒 ≤ MIN**，换来的是「一行字看得见」。
           与 _calTimelineLayout 的关系：那边的 blockBottom(x, top) 就是这一式的
           展开 max(top + MIN, 结束时刻)，两处必须保持一致 —— 布局按它估算
           撑高、这里按它出图，口径一变就会出现「布局以为的块高」与「实际块高」
           不符，块会被顶出所属时间带。 */
        const height = Math.max(WEEK_MIN_BLOCK_H, yOf(x.end) - top);
        prevBottom = top + height;

        /* 块够高就上下两行：标题一行、完整区间一行。
           不够高（当天首 / 末条基本都是这种）就压成一行，时间只写节点时间 ——
           宁可少写个结束时间，也不能让记录自己的那个时间整个看不见。
           一行时把时间放在标题**前面**：时间短且固定，放前面保证不会被裁掉，
           要裁就裁标题，反正完整记录还挂在悬停气泡上。 */
        const compact = height < WEEK_SHOWTIME_H;
        const label =
          !compact && x.hasRange
            ? `${this._fmtMin(x.start)} - ${this._fmtMin(x.end)}`
            : this._fmtMin(x.range.start);

        const r = x.record;
        const c = this._calRecordColor(r);
        const isTask = this._isTaskRecord(r);
        const done = !!(r && r.done);
        const hint = this._iconHint(r);
        const tip = `${r.time || ""} ${r.type || ""}：${this._brToSpace(r.content)}${hint ? ` (${hint})` : ""}`.trim();
        const style = `top:${top.toFixed(1)}px;height:${height.toFixed(1)}px${
          c ? `;--tt-c:${c}` : ""
        }`;
        /* 时间前面挂一枚思源内置的表针图标（iconClock），受「时间图标」开关控制。
           直接用 #iconClock 符号 —— 它与插件里其它图标同一套来源，
           symbol 自带 stroke="currentColor"，所以颜色自动跟这一行的文字色走，
           深浅（含内容颜色开关带来的透明度）都不用在这里管。
           尺寸与偏移写在 index.css 的 .north-caltab-wv-event-time-icon 里。 */
        const clockIcon = this._calShowIcon()
          ? `<svg class="north-caltab-wv-event-time-icon" viewBox="0 0 24 24" fill="currentColor" width="11" height="11"><use xlink:href="#iconClock"></use></svg>`
          : "";
        const timeSpan = `<span class="north-caltab-wv-event-time">${clockIcon}${escapeHtml(
          label
        )}</span>`;
        /* 标题写成「类型 | 内容」（对齐参考图里的日程块），受「展示类型」开关控制。
           只有时间轴视图（周 / 三日 / 日）这样，月视图条目与当天详情的列表仍只显示内容 ——
           那两处一行里塞不下类型，硬加会把内容挤没。
           没有类型的记录不补分隔符，免得出现孤零零一个「| 内容」。 */
        const titleSpan = `<span class="north-caltab-wv-event-title">${
          isTask
            ? `<button class="north-caltab-taskbox" type="button" data-caltab-taskdone="${escapeHtml(
                r.id || ""
              )}" data-done="${done ? "1" : ""}" aria-pressed="${
                done ? "true" : "false"
              }" data-tip="${done ? "标记为未完成" : "标记为完成"}">${this._taskCheckSvg(
                "north-caltab-taskicon",
                14,
                true,
                done
              )}</button>`
            : ""
        }<span class="north-caltab-wv-event-titletext">${
          this._calShowType() && r.type ? `${escapeHtml(r.type)} | ` : ""
        }${escapeHtml(r.content || "")}</span>${done ? this._taskDoneBadge() : ""}</span>`;
        return `<div class="north-caltab-wv-event${
          compact ? " is-compact" : ""
        }${isTask ? " is-task" : ""}${
          done ? " is-done" : ""
        }" style="${style}" data-cal-id="${escapeHtml(
          r.id || ""
        )}" data-tip="${escapeHtml(tip)}">${compact ? timeSpan + titleSpan : titleSpan + timeSpan}</div>`;
      });
    }

    /* 时间轴正文的像素 y → 当天第几分钟（_calTabWvLayout.yOf 的逆函数）。
       yOf 是分段线性的：先按 cum 找到落在哪一小时，再在那一小时内线性内插。
       只给「Ctrl+滚轮 以光标为中心」用，算错也只是滚动位置偏一点。 */
    _calTabWvMinAt(y) {
      const L = this._calTabWvLayout;
      if (!L || !L.cum || !L.hourH) return 0;
      let h = 0;
      while (h < 23 && L.cum[h + 1] <= y) h++;
      const hh = L.hourH[h] > 0 ? L.hourH[h] : 1;
      return h * 60 + ((y - L.cum[h]) / hh) * 60;
    }

    /* 时间轴视图：Ctrl（macOS 也可 ⌘）+ 滚轮 缩放「每小时基础高度」。
       不按修饰键直接返回 —— 一个字节都不碰，普通滚动照旧。
       Ctrl+滚轮 在思源 / 浏览器里默认是「整个界面缩放」，所以必须 preventDefault，
       且用捕获阶段 + stopPropagation 抢在内核的监听之前把它吃掉，
       否则界面会跟着一起被放大。 */
    _onCalTabWheel(e, container) {
      if (!e.ctrlKey && !e.metaKey) return;
      const body = container && container.querySelector("#northCaltabWeekBody");
      if (!body) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = this._tlBaseH();
      const idx = TL_HOUR_STEPS.indexOf(cur);
      const nextIdx = Math.max(
        0,
        Math.min(TL_HOUR_STEPS.length - 1, (idx < 0 ? 0 : idx) + (e.deltaY < 0 ? 1 : -1))
      );
      const next = TL_HOUR_STEPS[nextIdx];
      if (next === cur) return; /* 已经顶到档位两端 */
      /* 记下光标正下方那一分钟、以及它在**可视区**里的 y：重绘后把它按回原处，
         缩放才是「以光标为中心」，而不是整体跳走。用一次就清。 */
      const rect = body.getBoundingClientRect();
      const offset = e.clientY - rect.top;
      this._calTabWvScrollAnchor = {
        min: this._calTabWvMinAt(body.scrollTop + offset),
        offset,
      };
      this._setTlBaseH(next);
      this._refreshCalendarTabs();
    }

    /* ============================================================
     * 表格视图（第六个段位）
     * 当月记录按日分组排成一张表：日期分组头 + 一行一条，表头与分组头都吸顶。
     * 数据与其它视图共用同一份（数据源 + 类型筛选 + 月份锚点），
     * 所以不会出现「切个视图就换了口径」。
     * 列只放四样：时间 / 类型 / 内容 / 时长 —— 恰好是其它视图都在表达的四件事，
     * 这里只是把它们排成能直接竖着扫的一列列，不额外发明新信息。
     * ============================================================ */

    /* 一天的记录 → 带「起止 + 时长」的行数据。
       起止与时长跟时间轴 / 统计同源（_resolveDayRanges，按「时间计算模式」算）：
       结束模式一条记录算「上一条 → 本条」，开始模式算「本条 → 下一条开始」；
       当天没有参照的那条不编区间（hasRange 为 false，时间列只写节点时间），
       时长仍按最小跨度计，好让分组头能报出一个「共 X」。不跨天。
       时间解析不出的行不编时长（表格里显示 —）。 */
    _calDayRows(records) {
      const rows = (records || []).map((r) => ({
        record: r,
        range: this._parseTimeRange(r && r.time),
      }));
      const timed = rows
        .filter((x) => x.range)
        .sort((a, b) => a.range.start - b.range.start);
      const ranges = this._resolveDayRanges(timed);
      timed.forEach((x, i) => {
        x.start = ranges[i].start;
        x.end = ranges[i].end;
        x.hasRange = ranges[i].hasRange;
        x.dur = ranges[i].dur;
      });
      /* 有时间的按时间先后靠前，没时间的沉到最后（顺序稳定，不再打乱） */
      return rows.sort((a, b) => {
        const sa = a.range ? a.range.start : Infinity;
        const sb = b.range ? b.range.start : Infinity;
        return sa - sb;
      });
    }

    /* 表格视图工具行的行匹配：搜索关键字（只搜「内容」这一列）+ 时间范围筛选
       （类型筛选走共用的 _calTabTypeFilter，已经在 _calTabRecordsByDate 里筛过，
       这里不重复）。搜索不分大小写；时间范围以「今天」为基准：
       今日 / 本周（按设置的每周起始日对齐）/ 本月，落在范围外的行整行不出现。 */
    _calTableRecordMatch(r, dateKey) {
      const tf = this._calTabTableTimeFilter;
      if (tf) {
        if (!dateKey) return false;
        const now = new Date();
        if (tf === "today") {
          if (dateKey !== this._calKey(now)) return false;
        } else if (tf === "week") {
          const start = this._calTabWeekStartDate(now);
          const end = new Date(start);
          end.setDate(start.getDate() + 6);
          const d = new Date(`${dateKey}T00:00:00`);
          if (d < start || d > end) return false;
        } else if (tf === "month") {
          if (dateKey.slice(0, 7) !== `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`)
            return false;
        }
      }
      const q = (this._calTabTableSearch || "").trim().toLowerCase();
      if (q) {
        const hay = this._brToSpace((r && r.content) || "").toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }

    /* 内容列的搜索高亮：把命中的片段包一层 mark（不分大小写，逐处都标）。
       先按原文定位再分段转义，保证用户内容里有 < > & 也不会破结构。 */
    _calTableHighlight(text, query) {
      const raw = String(text == null ? "" : text);
      const q = (query || "").trim().toLowerCase();
      if (!q) return escapeHtml(raw);
      const hay = raw.toLowerCase();
      let out = "";
      let i = 0;
      while (i < raw.length) {
        const hit = hay.indexOf(q, i);
        if (hit < 0) {
          out += escapeHtml(raw.slice(i));
          break;
        }
        out += escapeHtml(raw.slice(i, hit));
        out += `<mark class="north-caltab-table-mark">${escapeHtml(
          raw.slice(hit, hit + q.length)
        )}</mark>`;
        i = hit + q.length;
      }
      return out;
    }

    /* 表格视图的 HTML。返回 { count, html } —— 条数交给工具栏标题用。
       日期倒序（离今天近的排上面，对齐参考图），同一天内按时间正序。
       工具行的搜索 / 筛选在这里生效：先逐日过滤行，整天都被筛空的日期
       连分组头一起不出现，标题里的条数也跟着变成筛完的数量。 */
    _buildCalendarTableHtml(byDate, monthAnchor) {
      const WD = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const y = monthAnchor.getFullYear();
      const m = monthAnchor.getMonth();
      const daysInMonth = new Date(y, m + 1, 0).getDate();
      const dates = [];
      for (let d = 1; d <= daysInMonth; d++) {
        const key = this._calKey(new Date(y, m, d));
        if (byDate[key] && byDate[key].length) dates.push(key);
      }
      dates.reverse();

      const unit = this._calUnit();
      /* 搜索 + 筛选：先过滤再分组再计数，保证「标题条数 = 表里行数」 */
      const days = dates
        .map((key) => ({
          key,
          rows: this._calDayRows(
            (byDate[key] || []).filter((r) => this._calTableRecordMatch(r, key))
          ),
        }))
        .filter((d) => d.rows.length);
      const count = days.reduce((n, d) => n + d.rows.length, 0);
      if (!count) {
        /* 空态分两种：这个月真的一条都没有，还是被搜索 / 筛选筛空的 ——
           后者给一句能直接照做的提示，别让人对着空白发呆 */
        const constrained =
          (this._calTabTableSearch || "").trim() ||
          this._calTabTableTimeFilter ||
          this._calTabTypeFilter.size > 0;
        /* 空态文案与「当天弹窗」同一套措辞：量词换成文档时切掉首字（篇文档→文档） */
        return {
          count: 0,
          html: `<div class="north-caltab-table"><div class="north-caltab-table-empty">${escapeHtml(
            constrained
              ? "没有匹配的记录，试试清空搜索或筛选"
              : `这一个月还没有${unit.slice(1)}`
          )}</div></div>`,
        };
      }

      const collapsed = this._calTabTableCollapsed;
      const body = days
        .map(({ key, rows }) => {
          const day = new Date(`${key}T00:00:00`);
          const dayMin = rows.reduce((n, x) => n + (x.dur || 0), 0);
          const isToday = key === this._calKey(new Date());
          const isCollapsed = collapsed && collapsed.has(key);
          /* 分组头 = 折叠箭头 + 日期图标 + 日期星期（左）＋ 条数 / 当天合计时长（右）。
             整条带子**只干一件事：展开 / 收起**（用户明确要求，不要跳转）——
             所以带子本身就是折叠开关，不挂 data-cal-id。
             日期图标取「这一天对应文档」的图标颜色（docColor，见 _queryLifeLogDockRecords
             与 _queryCalendarDocs）；取不到就退回主色，不会变成无色。
             td 必须留在 table-cell 上（吸顶要靠它），左右分栏交给里面这层 flex。 */
          const first = rows.find((x) => x.record);
          const rec = first ? first.record : null;
          /* 这一天对应的文档：图标与颜色都取文档自己的。
             文档源记录的 icon/color 本来就是「这篇文档的」，直接可用；
             记录源是 join 出来的 docIcon/docColor。两种数据源共用一个取值口。 */
          const docColor = rec
            ? rec.docColor || (rec.icon ? rec.color || "" : "")
            : "";
          const docIcon = rec ? rec.docIcon || rec.icon || "" : "";
          const docTitle = rec && rec.docTitle ? rec.docTitle : "";
          /* 图标两态：emoji 码位（`1f4d5`）直接渲染成那个 emoji —— 那才是文档自己的图标；
             图片路径（material/xx.svg）没法稳定取到 URL，退回日历字形、只借用它的颜色。
             都没有就还是日历字形 + 主色，不会变成空白。 */
          const isEmoji = /^[0-9a-f]{1,8}$/i.test(docIcon);
          let iconHtml = "";
          if (isEmoji) {
            try {
              iconHtml = `<span class="north-caltab-table-gicon north-caltab-table-gemoji">${escapeHtml(
                String.fromCodePoint(parseInt(docIcon, 16))
              )}</span>`;
            } catch (e) {
              iconHtml = "";
            }
          }
          if (!iconHtml) {
            iconHtml = `<svg class="north-caltab-table-gicon"${
              docColor ? ` style="color:${escapeHtml(docColor)}"` : ""
            } viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#iconCalendar"></use></svg>`;
          }
          const tip = `${key} ${WD[day.getDay()]} · ${rows.length} ${unit}${
            dayMin ? ` · 共 ${this._fmtStatsDur(dayMin)}` : ""
          }${docTitle && docTitle !== key ? ` · ${docTitle}` : ""}`;
          const chevron = isCollapsed
            ? `<svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#iconRight"></use></svg>`
            : `<svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#iconDown"></use></svg>`;
          const head = `<tr class="north-caltab-table-group${
            isToday ? " is-today" : ""
          }${isCollapsed ? " is-collapsed" : ""}" data-tip="${escapeHtml(tip)}"><td colspan="4"${
            docColor ? ` style="--tt-doc-c:${escapeHtml(docColor)}"` : ""
          }>
                        <div class="north-caltab-table-gwrap" data-caltab-table-toggle="${escapeHtml(
                          key
                        )}">
                            <span class="north-caltab-table-gleft">
                                <span class="north-caltab-table-gchev">${chevron}</span>
                                ${iconHtml}
                                <span class="north-caltab-table-gdate">${escapeHtml(key)} ${
            WD[day.getDay()]
          }</span>
                            </span>
                            <span class="north-caltab-table-gmeta">${rows.length} ${escapeHtml(
            unit
          )}${dayMin ? ` · 共 ${this._fmtStatsDur(dayMin)}` : ""}</span>
                        </div>
                    </td></tr>`;
          const trs = rows
            .map((x) => {
              const r = x.record;
              /* 类型色点复用取色入口；悬停气泡的文案与时间轴事件块一字不差 */
              const c = this._calRecordColor(r);
              const hint = this._iconHint(r);
              const tip = `${r.time || ""} ${r.type || ""}：${this._brToSpace(
                r.content
              )}${hint ? ` (${hint})` : ""}`.trim();
              const typeName = (r.type || "").trim();
              const isTask = this._isTaskRecord(r);
              const done = !!(r && r.done);
              /* 时间列：能算出区间就给区间（与时间轴同一口径）；
                 当天首 / 末条没有参照，只写记录里那个节点时间，不编端点出来 */
              const timeText = !x.range
                ? (r.time || "").trim() || "—"
                : x.hasRange
                ? `${this._fmtMin(x.start)} - ${this._fmtMin(x.end)}`
                : this._fmtMin(x.range.start);
              return `<tr class="north-caltab-table-row${isTask ? " is-task" : ""}${
                done ? " is-done" : ""
              }"${r.id ? ` data-cal-id="${escapeHtml(r.id)}"` : ""} data-tip="${escapeHtml(
                tip
              )}">
                        <td class="north-caltab-table-time">${escapeHtml(timeText)}</td>
                        <td class="north-caltab-table-type">${
                          typeName
                            ? `<span class="north-caltab-table-typepill" style="--tt-c:${
                                c || DEFAULT_TYPE_COLOR
                              }">${
                                isTask
                                  ? `<button class="north-caltab-taskbox" type="button" data-caltab-taskdone="${escapeHtml(
                                      r.id || ""
                                    )}" data-done="${done ? "1" : ""}" aria-pressed="${
                                      done ? "true" : "false"
                                    }" data-tip="${
                                      done ? "标记为未完成" : "标记为完成"
                                    }">${this._taskCheckSvg(
                                      "north-caltab-taskicon",
                                      12,
                                      true,
                                      done
                                    )}</button>`
                                  : ""
                              }${escapeHtml(typeName)}</span>`
                            : `<span class="north-caltab-table-none">—</span>`
                        }</td>
                        <td class="north-caltab-table-content"><span class="north-caltab-table-contenttext">${this._calTableHighlight(
                          this._brToSpace(r.content || ""),
                          this._calTabTableSearch
                        )}</span>${done ? this._taskDoneBadge() : ""}</td>
                        <td class="north-caltab-table-dur">${
                          x.dur ? this._fmtStatsDur(x.dur) : "—"
                        }</td>
                    </tr>`;
            })
            .join("");
          /* 收起的那一天只留分组头 —— 表头 / 分组头的吸顶不受影响（它们还在） */
          return head + (isCollapsed ? "" : trs);
        })
        .join("");

      return {
        count,
        html: `<div class="north-caltab-table">
                    <table class="north-caltab-table-tbl">
                        <colgroup>${CAL_TABLE_COLS.map((c) =>
                          c.width ? `<col style="width:${c.width}">` : "<col>"
                        ).join("")}</colgroup>
                        <thead><tr>${CAL_TABLE_COLS.map(
                          (c) =>
                            `<th${
                              c.num ? ' class="north-caltab-table-dur"' : ""
                            }><svg class="north-caltab-table-thicon" viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#${
                              c.icon
                            }"></use></svg>${c.label}</th>`
                        ).join("")}</tr></thead>
                        <tbody>${body}</tbody>
                    </table>
                </div>`,
      };
    }

    /* ============================================================
       习惯视图（表格旁边的段位）：把「记录类型」当习惯来追踪
       设置里挑中的每个类型 = 一张卡：标题 + 四个数字 + 一整年的格子。
       年格子 = 12 个月横向并排，每个月一小块「列＝周、行＝星期（日→六）」的日历
       （补齐首日前的空位后交给 CSS 的 grid-auto-flow: column 排，见样式表）。
       格子上色按目标模型（单位 × 方向 × 周期 × 目标值，见文件头「习惯视图」说明）：
       日目标比当天值与目标的倍数（坏习惯反过来，超标才上色）；
       周 / 月目标比周期内累计进度的步进带。5 级色全部自动推导，不用手填档位。
       没记录的日子只留一层淡底；格子可点 → 跳到那天的日视图。
       数据用**全量记录**（不走工具栏的类型筛选）：筛选问的是「这屏看哪些记录」，
       习惯页问的是「我挑的这几个类型这一年怎么样」—— 被筛掉就看不见自己了。
       ============================================================ */

    /* 设置里挑中的习惯类型名单；顺手清掉空串与重复 */
    _habitTypes() {
      const raw = Array.isArray(this.data.habitTypes) ? this.data.habitTypes : [];
      const seen = new Set();
      const list = [];
      raw.forEach((t) => {
        const name = String(t == null ? "" : t).trim();
        if (name && !seen.has(name)) {
          seen.add(name);
          list.push(name);
        }
      });
      return list;
    }

    /* 这一屏真正要铺的习惯名单 = 设置里挑中的 ∩ 「只看任务」。
       单独一个方法，是因为除了主列表，**前置关系图**也要用同一份 ——
       否则筛掉的习惯会从卡片里消失、却还留在关系图上，
       看着像"筛了个寂寞"。 */
    _habitShownTypes() {
      const all = this._habitTypes();
      const taskTypes = this._taskTypes();
      if (!this._calTabTaskOnly || !taskTypes.length) return all;
      return all.filter((t) => taskTypes.indexOf(t) >= 0);
    }

    /* 某个习惯的目标模型：{ unit, dir, period, goalUnit, goal, alias, group }。
       读取时统一规范化；**老配置在这里就地迁移**（不写盘，下一次保存自然落成新格式）：
       - 旧「target < 7」（每周 N 天）→ 周目标 + 天数计法 + 目标 N 天；
       - 旧「target = 7」（每天）→ 日目标 + 合合计 + 目标取旧阶梯第一档非空门槛
         （取不到按单位兜底：次数 1 次、分钟 30 分）—— 旧的 5 级色
         「≥1/2/3/4/5 × 门槛」和新的「≥k × 目标」完全一致，热力图不跳变。 */
    _habitConfig(type) {
      const all =
        this.data.habitConfig && typeof this.data.habitConfig === "object"
          ? this.data.habitConfig
          : {};
      const raw = all[type] && typeof all[type] === "object" ? all[type] : {};
      const unit = raw.unit === "min" ? "min" : "count";
      const dir = raw.dir === "bad" ? "bad" : "good";
      /* 别名：只影响习惯卡上显示的名字（类型名是数据层的，改不得）；
         留空就用类型名本身。 */
      const alias = String(raw.alias == null ? "" : raw.alias).trim();
      /* 分组：习惯设置里可把习惯归进某个组。存的是组名引用 ——
         引用了不存在的组（改名没跟上、组已删）一律按「未分组」算。 */
      const group = String(raw.group == null ? "" : raw.group).trim();

      let period = "day";
      let goalUnit = "value";
      let goal = 0;
      if (
        raw.period === "day" ||
        raw.period === "week" ||
        raw.period === "month"
      ) {
        /* 新格式：直接取 */
        period = raw.period;
        goalUnit = raw.goalUnit === "days" ? "days" : "value";
        const g = +raw.goal;
        goal = g > 0 ? g : HABIT_GOAL_DEFAULT[unit];
      } else {
        /* 老格式迁移：target = 每周几天（1..7） */
        const legacyTarget = +raw.target;
        if (legacyTarget >= 1 && legacyTarget < 7) {
          period = "week";
          goalUnit = "days";
          goal = Math.round(legacyTarget);
        } else {
          period = "day";
          const src = Array.isArray(raw.steps) ? raw.steps : [];
          const hit = src.find((t) => t !== "" && t != null && +t > 0);
          goal = hit ? +hit : HABIT_GOAL_DEFAULT[unit];
        }
      }
      if (period === "day") goalUnit = "value";
      goal = Math.max(1, Math.min(99999, Math.round(goal * 100) / 100));

      /* 浅档：等级 1 格子的浓度覆盖（"" = 标准 22%，"mid" = 32%，"deep" = 45%）。
         打卡一次就达标的习惯（每天 ≥ 1 次）全年都落在等级 1，标准色偏浅，
         让每个习惯自己决定要不要加深 —— 不影响别的习惯。 */
      const lv1 = raw.lv1 === "mid" || raw.lv1 === "deep" ? raw.lv1 : "";

      /* 时间范围：YYYY-MM-DD 字符串，一头没填 = 那头不限；两头都没填 = 一直都在。
         写反了（开始晚于结束）自动对调；老配置没有这两个字段，读出来就是空 —— 零迁移。 */
      const mkDay = (s) => {
        const m = String(s == null ? "" : s).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
      };
      let start = mkDay(raw.start);
      let end = mkDay(raw.end);
      if (start && end && start > end) {
        const t = start;
        start = end;
        end = t;
      }

      /* 内容口径三件套：命中词 / 排除词 / 数字次数。
         都给了安全兜底 —— 老配置里压根没有这几个键，读出来就是「不筛、记 1 次」，
         行为与加这三条之前完全一致（零迁移）。 */
      const match = String(raw.match == null ? "" : raw.match).trim();
      const exclude = String(raw.exclude == null ? "" : raw.exclude).trim();
      const num = raw.num === true || raw.num === "true";
      const pick = HABIT_NUM_PICKS.some((o) => o.value === raw.pick)
        ? raw.pick
        : "sum";
      /* 前置习惯：数组（习惯关系图用，见「习惯关系图」那一节）。
         老配置没有这个键 → 空数组，零迁移。这里只做粗筛（去空、去重、去掉自己），
         真正「只认还在追踪的习惯」在 _habitPreList 里做 —— 那张名单会变。 */
      const preSeen = new Set();
      const pre = [];
      (Array.isArray(raw.pre) ? raw.pre : []).forEach((n) => {
        const name = String(n == null ? "" : n).trim();
        if (!name || name === type || preSeen.has(name)) return;
        preSeen.add(name);
        pre.push(name);
      });
      /* 维持成本档（国策框架）：只认那四个值，没标 / 值不认识一律当「没标」。
         老配置没有这个键 → 空串，图上不画竖条、不影响任何判断（零迁移）。 */
      const cost = HABIT_COSTS.some((o) => o.value === raw.cost) ? raw.cost : "";

      return {
        unit,
        dir,
        period,
        goalUnit,
        goal,
        alias,
        group,
        lv1,
        start,
        end,
        match,
        exclude,
        num,
        pick,
        pre,
        cost,
      };
    }

    /* 写回某个习惯的目标模型（_persist 存的是整份 settings，新键自动落盘）。
       只写新格式字段 —— 旧的 target / steps 在下一次保存后自然消失。 */
    _habitSetConfig(type, cfg) {
      const all = Object.assign({}, this.data.habitConfig || {});
      const g = +cfg.goal;
      /* 时间范围：只认 YYYY-MM-DD，写反自动对调，非法值当「不限」 */
      const mkDay = (s) => {
        const m = String(s == null ? "" : s).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
      };
      let start = mkDay(cfg.start);
      let end = mkDay(cfg.end);
      if (start && end && start > end) {
        const t = start;
        start = end;
        end = t;
      }
      all[type] = {
        unit: cfg.unit === "min" ? "min" : "count",
        dir: cfg.dir === "bad" ? "bad" : "good",
        period:
          cfg.period === "week" || cfg.period === "month" ? cfg.period : "day",
        goalUnit:
          cfg.period !== "day" && cfg.goalUnit === "days" ? "days" : "value",
        goal: g > 0 ? Math.min(99999, Math.round(g * 100) / 100) : HABIT_GOAL_DEFAULT[cfg.unit === "min" ? "min" : "count"],
        alias: String(cfg.alias == null ? "" : cfg.alias).trim(),
        group: String(cfg.group == null ? "" : cfg.group).trim(),
        lv1: cfg.lv1 === "mid" || cfg.lv1 === "deep" ? cfg.lv1 : "",
        start,
        end,
        match: String(cfg.match == null ? "" : cfg.match).trim(),
        exclude: String(cfg.exclude == null ? "" : cfg.exclude).trim(),
        num: cfg.num === true || cfg.num === "true",
        pick: HABIT_NUM_PICKS.some((o) => o.value === cfg.pick) ? cfg.pick : "sum",
        /* 前置习惯（习惯关系图）：存名字数组，去空去重去自己。
           指向没在追踪的习惯时读的时候会被 _habitPreList 滤掉，
           所以这里不做「必须在 habitTypes 里」的校验 —— 那个名单随时会变。 */
        pre: (Array.isArray(cfg.pre) ? cfg.pre : [])
          .map((n) => String(n == null ? "" : n).trim())
          .filter((n, i, arr) => n && n !== type && arr.indexOf(n) === i),
        /* 维持成本档（国策框架）：只存那四个值，没标就是空串 */
        cost: HABIT_COSTS.some((o) => o.value === cfg.cost) ? cfg.cost : "",
      };
      this.data.habitConfig = all;
      this._persist("保存习惯目标");
    }

    /* ===================== 习惯分组 ===================== */

    /* 分组名列表：去空、去重、保序（this.data.habitGroups 存的就是名字数组） */
    _habitGroupList() {
      const raw = Array.isArray(this.data.habitGroups)
        ? this.data.habitGroups
        : [];
      const seen = new Set();
      const list = [];
      raw.forEach((n) => {
        const name = String(n == null ? "" : n).trim();
        if (name && !seen.has(name)) {
          seen.add(name);
          list.push(name);
        }
      });
      return list;
    }

    /* 某个习惯归在哪个组；组名失效（组被删 / 改名没跟上）按「未分组」算，
       不会在习惯页里冒出一个幽灵分组头。 */
    _habitGroupOf(type) {
      const cfg = this.data.habitConfig && this.data.habitConfig[type];
      const name = String((cfg && cfg.group) == null ? "" : cfg.group).trim();
      return this._habitGroupList().indexOf(name) >= 0 ? name : "";
    }

    /* 把习惯收进 / 移出分组：group 为空 = 未分组 */
    _habitSetGroup(type, group) {
      const name = String(group == null ? "" : group).trim();
      const cfg = this._habitConfig(type);
      cfg.group = name;
      this._habitSetConfig(type, cfg);
    }

    /* 某个分组的鼓励语 / 说明。说明单独存一张映射表（habitGroupDescs：
       组名 → 文案），不混进 habitGroups 名单里 —— 名单继续只存名字，
       老数据不用迁移；键随组改名 / 删组同步搬运。配过才有值。 */
    _habitGroupDesc(name) {
      const all =
        this.data.habitGroupDescs &&
        typeof this.data.habitGroupDescs === "object"
          ? this.data.habitGroupDescs
          : {};
      return String(all[name] == null ? "" : all[name]).trim();
    }

    /* 某分组在习惯页是否展开。默认收成紧凑卡，点卡才展开成全年热力；
       状态存 habitGroupExpanded（组名 → true），随设置落盘、下次回来保持。 */
    _habitGroupOpen(name) {
      const all = this.data.habitGroupExpanded;
      return !!(all && typeof all === "object" && all[name]);
    }

    /* 可挑的类型 = 数据里**实际出现过**的类型（与工具栏筛选面板同一份口径），
       按条数从多到少排；一条记录都没有的类型挑来也没意义。 */
    _habitCandidates() {
      const count = new Map();
      (this._calSourceRecords() || []).forEach((r) => {
        const t = ((r && r.type) || "").trim();
        if (t) count.set(t, (count.get(t) || 0) + 1);
      });
      return Array.from(count.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"))
        .map(([name, cnt]) => ({
          name,
          cnt,
          color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
        }));
    }

    /* 习惯视图「范围」模式的窗口：把起止日期串（YYYY-MM-DD）解析成 Date 与标题。
       没配过（或没配全）就给默认「本月 1 日 ~ 月末」（整月，与卡片上「查看窗口」
       的「本月」预设口径一致）；起止颠倒时自动对调，用户在两个输入框里先填了
       靠后的日期也不会显示成空白。 */
    _habitRangeWindow() {
      const mk = (s) => {
        const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
      };
      const today = new Date();
      /* 范围存在插件数据里（this.data.habitRange，落盘持久）——
         重启思源、重开插件都还在，除非用户自己改 / 重置。 */
      const r = this.data.habitRange || {};
      let s = mk(r.start);
      let e = mk(r.end);
      /* 默认给整月（月末那一天 = 下个月的第 0 天）。本月还没过完时，
         尾巴上的日子在格子里会被压淡，一眼看得出是「未来」而不是「没记录」。 */
      if (!s) s = new Date(today.getFullYear(), today.getMonth(), 1);
      if (!e) e = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      if (s.getTime() > e.getTime()) {
        const t = s;
        s = e;
        e = t;
      }
      const fk = (d) =>
        d.getFullYear() +
        "-" +
        String(d.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(d.getDate()).padStart(2, "0");
      return {
        start: s,
        end: e,
        startKey: fk(s),
        endKey: fk(e),
        label: `${s.getMonth() + 1}月${s.getDate()}日 ~ ${e.getMonth() + 1}月${e.getDate()}日`,
      };
    }

    /* ============ 习惯自己的「查看窗口」============
       背景：顶上那排段位（日 / 周 / 月 / 年 / 范围）原来只有一个，改一下所有习惯
       都跟着变。但每个习惯想看的时段本来就不一样 —— 打卡想看「近 100 天」，
       另一个只看「本月」。所以这里给**每个习惯**存一份自己的窗口。

       两层分工（别搞混）：
       - 顶部段位管**形态**（日卡 / 周条 / 月历 / 年热力 / 范围流式格），整屏一致；
       - 这份窗口只管**范围模式下自己那一段**，没配过就用顶部那对全局日期。
       所以配过窗口的习惯照样跟着段位换形态，切到月视图就是月视图。

       存的是**预设名**（month / d7 / d100…）而不是死日期，所以「本月」到了
       下个月自动就是新的一月；只有「自定义」才把起止日期落成字符串。 */

    /* 预设名 → 具体起止（相对「今天」现算） */
    _habitViewPresetRange(preset) {
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const back = (n) => {
        const d = new Date(today);
        d.setDate(d.getDate() + n);
        return d;
      };
      if (preset === "month") {
        /* 一整月：月初到**月末**（不是到今天就截断）—— 看的是「这个月我坚持得
           怎么样」，右边还能顺带看出这个月还剩几天。口径与顶部全局范围的默认值
           完全一致，同一个「本月」在两处是同一个意思。
           过完的日子照常上色；还没到的日子由 mkRange 挂 is-future 压淡。 */
        return {
          start: new Date(now.getFullYear(), now.getMonth(), 1),
          end: new Date(now.getFullYear(), now.getMonth() + 1, 0),
        };
      }
      if (preset === "prevMonth") {
        const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        return {
          start: first,
          end: new Date(first.getFullYear(), first.getMonth() + 1, 0),
        };
      }
      if (preset === "d7") return { start: back(-6), end: today };
      if (preset === "d30") return { start: back(-29), end: today };
      if (preset === "d100") return { start: back(-99), end: today };
      return null;
    }

    /* 某个习惯自己的查看窗口：{ preset, start, end, startKey, endKey, label }；
       null = 跟随顶部。自定义的起止写反了自动对调（与全局范围同一套宽容度）。 */
    _habitViewRange(type) {
      const all =
        this.data.habitViews && typeof this.data.habitViews === "object"
          ? this.data.habitViews
          : {};
      const raw = all[type];
      if (!raw || typeof raw !== "object") return null;
      const mk = (s) => {
        const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
      };
      const fk = (d) =>
        d.getFullYear() +
        "-" +
        String(d.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(d.getDate()).padStart(2, "0");
      const preset = String(raw.preset || "");
      let s;
      let e;
      let label;
      if (preset === "custom") {
        s = mk(raw.start);
        e = mk(raw.end);
        /* 只填了一头（还没选另一头）时按「跟随顶部」算，不画半个窗口 */
        if (!s || !e) return null;
        label = `${s.getMonth() + 1}月${s.getDate()}日 ~ ${e.getMonth() + 1}月${e.getDate()}日`;
      } else {
        const p = this._habitViewPresetRange(preset);
        if (!p) return null;
        s = p.start;
        e = p.end;
        label = HABIT_VIEW_LABEL[preset] || "自定义";
      }
      if (s.getTime() > e.getTime()) {
        const t = s;
        s = e;
        e = t;
      }
      return {
        preset,
        start: s,
        end: e,
        startKey: fk(s),
        endKey: fk(e),
        label,
      };
    }

    /* 写 / 清某个习惯的查看窗口。preset 为空 = 清掉这份记录，回到「跟随顶部」；
       custom 要一并给 start / end（YYYY-MM-DD）。落盘走 _persist，
       重启思源、重开插件都还在。 */
    _habitSetView(type, preset, start, end) {
      const all = Object.assign({}, this.data.habitViews || {});
      if (!preset) delete all[type];
      else if (preset === "custom") {
        all[type] = {
          preset: "custom",
          start: String(start || ""),
          end: String(end || ""),
        };
      } else all[type] = { preset };
      this.data.habitViews = all;
      this._persist("保存习惯查看窗口");
    }

    /* ============ 习惯关系图（前置习惯）============
       需求：一个习惯总也养不成的时候，别硬啃 —— 往回找它的**前置习惯**，
       先做阻力最小的那一步，目标习惯才立得住。

       数据存在 habitConfig[type].pre（前置习惯名数组），与其它习惯配置一起落盘；
       只认**还在追踪的**习惯（habitTypes）—— 一条指向没在追踪的习惯的连线，
       在图上是个既点不开也配不了的幽灵节点，读的时候直接滤掉。

       图按前置链**分列**：没有前置的在最左（0 列），其余按「前置里最深的那个 + 1」
       落列，所以箭头永远从左指向右，读起来就是「先把左边做起来，右边才立得住」。

       图上再叠一层**链路状态**（只用真实数据，不加锁、不隐藏任何节点）：
       节点三态 —— 达标（照常）／未达标（中性灰，是「事实」不是「惩罚」）／
       还没轮到（最淡一档：前置一个都没达标，或开始日期还没到）；
       边三态 —— 通（前置达标、目标也达标）／弱（前置达标但目标没跟上，实线更淡，
       代表「这一步没接上」）／断（前置自己没达标，灰虚线，代表「链条还没走到这」）。
       再顺着链找第一个「前置达标、目标没跟上」的节点，挂一枚「当前卡点」——
       它和「建议起点」正好配成一对：一个说从哪起步，一个说现在堵在哪。

       另外还有**维持成本档**（见 HABIT_COSTS）：状态说的是「做没做到」（事实），
       成本档说的是「这一步靠什么撑着」（设定）。它只管两件事 —— 卡片左边那根竖条
       画不画（没标就不画），以及「建议起点」先挑成本低的（胜于易胜）。
       之所以要这一维：前置很容易变成「拿一个要意志力的习惯，去撑另一个要意志力的
       习惯」，那种链看着长、其实很脆 —— 竖条就是让「哪一环是硬支撑」一眼可见。

       节点是绝对定位的卡片、连线是铺在下面的一层 SVG：卡片等宽等高、列距固定，
       所以连线不用测 DOM 就能算准，重绘成本几乎为零（几十张卡也只是几十个 div）。 */

    /* 某个习惯的「前置习惯」名单：只认还在追踪的习惯，顺手去掉自己与重复项 */
    _habitPreList(type) {
      const cfg = this.data.habitConfig && this.data.habitConfig[type];
      const raw = cfg && Array.isArray(cfg.pre) ? cfg.pre : [];
      /* 名单口径跟这一屏一致：被「任务」筛掉的习惯不该还挂在关系图上 */
      const all = this._habitShownTypes();
      const seen = new Set();
      const list = [];
      raw.forEach((n) => {
        const name = String(n == null ? "" : n).trim();
        if (!name || name === type || seen.has(name)) return;
        if (all.indexOf(name) < 0) return;
        seen.add(name);
        list.push(name);
      });
      return list;
    }

    /* 反向：谁把 type 当前置习惯（同样只认还在追踪的习惯） */
    _habitPostList(type) {
      return this._habitShownTypes().filter(
        (t) => t !== type && this._habitPreList(t).indexOf(type) >= 0
      );
    }

    /* 从 from 顺着「下游」（谁把我当前置）能不能走到 to。
       加关系前用它挡环 —— 环会让分列算法失效，图会缩成一团，也读不出先后。 */
    _habitReaches(from, to) {
      const seen = new Set([from]);
      const stack = [from];
      while (stack.length) {
        const cur = stack.pop();
        const next = this._habitPostList(cur);
        for (let i = 0; i < next.length; i++) {
          const n = next[i];
          if (n === to) return true;
          if (!seen.has(n)) {
            seen.add(n);
            stack.push(n);
          }
        }
      }
      return false;
    }

    /* 写回某个习惯的前置名单（走 _habitSetConfig，与其它习惯配置一起落盘） */
    _habitSetPre(type, list) {
      /* 写回时按**全量**习惯校验：任务筛选只是"这一屏怎么看"，
         不能因为它把用户配好的前置关系悄悄删掉。 */
      const all = this._habitTypes();
      const seen = new Set();
      const next = [];
      (Array.isArray(list) ? list : []).forEach((n) => {
        const name = String(n == null ? "" : n).trim();
        if (!name || name === type || seen.has(name)) return;
        if (all.indexOf(name) < 0) return;
        seen.add(name);
        next.push(name);
      });
      const cfg = this._habitConfig(type);
      cfg.pre = next;
      this._habitSetConfig(type, cfg);
    }

    /* 加 / 删一条前置关系。返回 "added" / "removed" / "cycle" / "self" ——
       调用方据此给提示（只有「会绕回自己」需要跟用户解释一句）。 */
    _habitTogglePre(type, cand) {
      if (!type || !cand || type === cand) return "self";
      const cur = this._habitPreList(type);
      const at = cur.indexOf(cand);
      if (at >= 0) {
        this._habitSetPre(
          type,
          cur.filter((n) => n !== cand)
        );
        return "removed";
      }
      if (this._habitReaches(type, cand)) return "cycle";
      this._habitSetPre(type, cur.concat(cand));
      return "added";
    }

    /* 近 30 天的完成率（%）—— 口径完全交给 _habitPeriodStats：
       日目标按天结算、周 / 月目标按完整周期结算，坏习惯也算得对。
       窗口跨年时用 _habitRangeData 把两年合起来，与卡片上的「本期成绩」同源。 */
    _habitRate30(type) {
      const cfg = this._habitConfig(type);
      const now = new Date();
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const start = new Date(end);
      start.setDate(start.getDate() - 29);
      const { days } = this._habitRangeData(type, { start, end });
      const s = this._habitPeriodStats(days, cfg, start, 30, now);
      return s && s.rate != null ? s.rate : null;
    }

    /* 这个习惯**当前这一期**达标了吗（日目标看今天、周目标看本周、月目标看本月）。
       关系图的「链路状态」用它当唯一判据 —— 与习惯页顶部那句
       「今日完成 / 本期达成」完全同一个口径，不给图另算一套。
       注意这里**不看**「查看窗口」：那枚胶囊管的是卡片上画哪一段日子，
       跟「这一期到底做没做到」是两件事。 */
    _habitAchievedNow(type) {
      const cfg = this._habitConfig(type);
      const now = new Date();
      const year = now.getFullYear();
      const { days } = this._habitYearData(type, year);
      if (cfg.period === "day") {
        return this._habitPeriodAchieved(
          cfg,
          this._habitDayValue(days, this._calKey(now), cfg)
        );
      }
      if (cfg.period === "week") {
        return this._habitPeriodAchieved(
          cfg,
          this._habitPeriodSum(days, cfg, this._calTabWeekStartDate(now), 7)
        );
      }
      return this._habitPeriodAchieved(
        cfg,
        this._habitPeriodSum(
          days,
          cfg,
          new Date(year, now.getMonth(), 1),
          new Date(year, now.getMonth() + 1, 0).getDate()
        )
      );
    }

    /* 关系图分层：layer(n) = 前置链上离「起点」有多远（没有前置 = 最上面第 0 层）。
       同层顺序先按习惯配置顺序铺，再按「前置们的平均序号」微调两轮；
       自上而下排布时，这个顺序让同一父节点分出的兄弟尽量挨在一起，
       连线交叉更少，而且结果确定（同一份数据每次画出来一样）。 */
    _habitChainLayout(nodes, preOf) {
      const order = new Map(nodes.map((n, i) => [n, i]));
      const layerOf = new Map();
      const calc = (n, stack) => {
        if (layerOf.has(n)) return layerOf.get(n);
        /* 兜底：数据里万一有环（手工改过配置文件），别在这里转死 */
        if (stack.has(n)) return 0;
        stack.add(n);
        let best = 0;
        preOf(n).forEach((p) => {
          if (!order.has(p)) return;
          best = Math.max(best, calc(p, stack) + 1);
        });
        stack.delete(n);
        layerOf.set(n, best);
        return best;
      };
      nodes.forEach((n) => calc(n, new Set()));
      const maxL = nodes.reduce((m, n) => Math.max(m, layerOf.get(n) || 0), 0);
      const cols = [];
      for (let i = 0; i <= maxL; i++) cols.push([]);
      nodes.forEach((n) => cols[layerOf.get(n) || 0].push(n));
      const rowOf = new Map();
      const settle = () =>
        cols.forEach((col) => col.forEach((n, i) => rowOf.set(n, i)));
      settle();
      for (let pass = 0; pass < 2; pass++) {
        for (let li = 1; li < cols.length; li++) {
          const bary = new Map();
          cols[li].forEach((n) => {
            const ps = preOf(n).filter((p) => rowOf.has(p));
            const v = ps.length
              ? ps.reduce((s, p) => s + rowOf.get(p), 0) / ps.length
              : rowOf.get(n) || 0;
            bary.set(n, v);
          });
          cols[li].sort(
            (a, b) => bary.get(a) - bary.get(b) || order.get(a) - order.get(b)
          );
          settle();
        }
      }
      return { layerOf, cols };
    }

    /* 关系图这一块是否展开（默认展开；用户收起来才落盘 false） */
    _habitChainOpen() {
      return !(this.data && this.data.habitChainOpen === false);
    }

    /* 习惯视图里那一整块「前置习惯」关系图。 */
    _habitChainSectionHtml() {
      /* 与卡片列表同一份名单（含「只看任务」的收窄），
         否则筛掉的习惯还会留在图上，看着像筛漏了 */
      const types = this._habitShownTypes();
      if (!types.length) return "";
      const sicon = (id) =>
        `<svg class="north-caltab-habit-sicon" viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><use xlink:href="#${id}"></use></svg>`;
      const open = this._habitChainOpen();
      const edit = !!this._calTabChainEdit;
      const pick = types.indexOf(this._calTabChainPick) >= 0 ? this._calTabChainPick : "";
      const preOf = (t) => this._habitPreList(t);
      let edgeCount = 0;
      types.forEach((t) => {
        edgeCount += preOf(t).length;
      });
      const nameOf = (t) => {
        const cfg = this._habitConfig(t);
        return cfg.alias || t;
      };
      const colorOf = (t) => this._colorOf(t) || DEFAULT_TYPE_COLOR;

      /* 只有一个习惯时连不成关系（自己不能当前置）：给一句说明就收工 */
      if (types.length < 2) {
        /* 被「任务」筛到只剩一个时，别让人以为习惯配少了 ——
           真正的原因在这一屏的筛选上，提示语要说对地方。 */
        const byTask =
          !!this._calTabTaskOnly && this._habitTypes().length > types.length;
        return `<div class="north-caltab-chain">
                <div class="north-caltab-chain-head">
                    <span class="north-caltab-chain-title">${sicon(
                      "iconGraph"
                    )}前置习惯</span>
                    <span class="north-caltab-chain-sub">${
                      byTask ? "当前只看任务，只剩一个习惯" : "至少两个习惯才能连成关系"
                    }</span>
                </div>
                <div class="north-caltab-chain-note">${
                  byTask
                    ? "关系图至少要两个习惯。再点一次「任务」看全部习惯，或者把另一个习惯类型也标成任务。"
                    : "关系图至少要两个习惯：一个总也养不成的目标习惯，加几个能替它开路的「前置习惯」。去「设置 → 习惯设置」里再挑一个类型吧。"
                }</div>
            </div>`;
      }

      const head = `<div class="north-caltab-chain-head">
            <button type="button" class="north-caltab-chain-toggle" data-caltab-chaintoggle data-tip="${
              open ? "收起" : "展开"
            }">${CHAIN_CHEV_SVG}</button>
            <span class="north-caltab-chain-title">${sicon("iconGraph")}前置习惯</span>
            <span class="north-caltab-chain-sub">${
              edgeCount
                ? `${types.length} 个习惯 · ${edgeCount} 条前置关系`
                : "还没有设置前置关系"
            }</span>
            <button type="button" class="north-caltab-chain-btn${
              edit ? " on" : ""
            }" data-caltab-chainedit>${edit ? "完成编辑" : "编辑关系"}</button>
        </div>`;

      if (!open) {
        return `<div class="north-caltab-chain is-closed">${head}</div>`;
      }

      /* —— 编辑面板：先点一张卡选中它，再点其它习惯把「前置」开关打开 / 关掉。
         会绕回自己的那条直接禁用 —— 用户点上去什么也不会发生，比弹一句
         「不能成环」更好懂。 —— */
      let panel = "";
      if (edit) {
        if (!pick) {
          panel = `<div class="north-caltab-chain-panel">
                    <span class="north-caltab-chain-plabel">编辑关系</span>
                    <span class="north-caltab-chain-pnote">点下面任意一张习惯卡，给它挑前置习惯 —— 先做哪个，这个才立得住。</span>
                </div>`;
        } else {
          const cur = preOf(pick);
          const chips = types
            .filter((t) => t !== pick)
            .map((t) => {
              const on = cur.indexOf(t) >= 0;
              const cyc = !on && this._habitReaches(pick, t);
              return `<button type="button" class="north-caltab-chain-chip${
                on ? " on" : ""
              }${cyc ? " is-cycle" : ""}" style="--tt-c:${escapeHtml(
                colorOf(t)
              )}" data-caltab-chaintarget="${escapeHtml(
                pick
              )}" data-caltab-chaincand="${escapeHtml(t)}"${
                cyc ? ` data-tip="选它会让关系绕回自己"` : ""
              }><i></i>${escapeHtml(nameOf(t))}</button>`;
            })
            .join("");
          panel = `<div class="north-caltab-chain-panel">
                    <span class="north-caltab-chain-plabel">给「${escapeHtml(
                      nameOf(pick)
                    )}」挑前置习惯</span>
                    <span class="north-caltab-chain-pchips">${chips}</span>
                    ${
                      cur.length
                        ? `<button type="button" class="north-caltab-chain-pclear" data-caltab-chainclear="${escapeHtml(
                            pick
                          )}">清空</button>`
                        : ""
                    }
                    <span class="north-caltab-chain-pnote">选中的就是它的前置 —— 箭头从前置指向它。绕回自己的那条会自动禁用。</span>
                </div>`;
        }
      }

      /* —— 分层 + 定位（自上而下的国策树）——
         第 0 层是根：没有前置的习惯，全部横排在最上面；
         下一层按「前置节点的中心点」找位置，多个前置就取平均，
         同一父节点分出来的兄弟围绕父节点左右展开。最后把整张图
         平移到画布内，层级关系不会被左边的 zero 坐标挤偏。 */
      const { layerOf, cols } = this._habitChainLayout(types, preOf);
      /* 根层重排：把互相有前置关系的根放进同一片连通分支里，孤立的根
         （计划、固这类没有下游的）集中放到最右边。否则两个本来相连的分支
         中间夹着孤点，孩子只能远远地吊在父节点下面，国策树会显得松散。 */
      const rootRow = cols[0] || [];
      if (rootRow.length > 1) {
        const comp = new Map(types.map((t) => [t, t]));
        const findRoot = (x) => {
          let r = x;
          while (comp.get(r) !== r) r = comp.get(r);
          while (comp.get(x) !== r) {
            const next = comp.get(x);
            comp.set(x, r);
            x = next;
          }
          return r;
        };
        types.forEach((t) =>
          preOf(t).forEach((p) => {
            if (!comp.has(p)) return;
            const a = findRoot(t);
            const b = findRoot(p);
            if (a !== b) comp.set(a, b);
          })
        );
        const groups = new Map();
        rootRow.forEach((r, i) => {
          const key = findRoot(r);
          if (!groups.has(key)) {
            groups.set(key, { roots: [], first: i, linked: false });
          }
          groups.get(key).roots.push(r);
        });
        types.forEach((t) => {
          if (rootRow.indexOf(t) >= 0) return;
          const g = groups.get(findRoot(t));
          if (g) g.linked = true;
        });
        cols[0] = Array.from(groups.values())
          .sort(
            (a, b) =>
              Number(b.linked) - Number(a.linked) || a.first - b.first
          )
          .reduce((all, g) => all.concat(g.roots), []);
      }
      const layerCount = cols.length;
      const padX = 6;
      const padTop = 8;
      const padBottom = 10;
      const nodeStep = CHAIN_CARD_W + CHAIN_COL_GAP;
      const centerOf = new Map();
      cols.forEach((row) => {
        const ranked = row
          .map((t, idx) => {
            const ps = preOf(t).filter((p) => centerOf.has(p));
            const desired = ps.length
              ? ps.reduce((sum, p) => sum + centerOf.get(p), 0) / ps.length
              : idx * nodeStep + CHAIN_CARD_W / 2;
            return { t, desired, idx };
          })
          .sort((a, b) => a.desired - b.desired || a.idx - b.idx);
        /* 同父同位置的兄弟：围绕父节点中心向两边铺开，不在右边排成一长串 */
        for (let i = 0; i < ranked.length; ) {
          let j = i + 1;
          while (j < ranked.length && Math.abs(ranked[j].desired - ranked[i].desired) < 1) j++;
          const count = j - i;
          if (count > 1) {
            const base = ranked[i].desired;
            for (let k = i; k < j; k++) {
              ranked[k].desired = base + (k - i - (count - 1) / 2) * nodeStep;
            }
          }
          i = j;
        }
        ranked.sort((a, b) => a.desired - b.desired || a.idx - b.idx);
        let lastCenter = null;
        ranked.forEach((item) => {
          const c =
            lastCenter == null
              ? item.desired
              : Math.max(item.desired, lastCenter + nodeStep);
          centerOf.set(item.t, c);
          lastCenter = c;
        });
      });
      let minLeft = Infinity;
      let maxRight = -Infinity;
      centerOf.forEach((c) => {
        minLeft = Math.min(minLeft, c - CHAIN_CARD_W / 2);
        maxRight = Math.max(maxRight, c + CHAIN_CARD_W / 2);
      });
      if (!Number.isFinite(minLeft)) {
        minLeft = 0;
        maxRight = CHAIN_CARD_W;
      }
      const offsetX = padX - minLeft;
      const baseWidth = padX + (maxRight - minLeft) + padX;
      let width = baseWidth;
      const height =
        padTop +
        layerCount * CHAIN_CARD_H +
        Math.max(0, layerCount - 1) * CHAIN_ROW_GAP +
        padBottom;
      const pos = new Map();
      cols.forEach((row, li) => {
        row.forEach((t) => {
          pos.set(t, {
            x: centerOf.get(t) + offsetX - CHAIN_CARD_W / 2,
            y: padTop + li * (CHAIN_CARD_H + CHAIN_ROW_GAP),
          });
        });
      });

      /* —— 链路状态 · 节点三态 ——
         只看**真实发生过的事**（_habitAchievedNow，与习惯页顶部「今日完成 /
         本期达成」同一个口径），不给「达标与否」另造一套算法。
         这里只叠一层状态：不加锁、不隐藏、不把你明明做到了的习惯压暗 ——
         未达标是灰色的**事实**，「还没轮到」才是「先别管这个」。 */
      const todayKey = this._calKey(new Date());
      const achieved = new Map();
      types.forEach((t) => achieved.set(t, this._habitAchievedNow(t)));

      /* —— 链路状态 · 维持成本档 ——
         状态说的是**事实**（做没做到），成本档说的是**设定**（这一步靠什么撑着），
         两件事各归各位：成本档不参与节点 / 边的状态判断，只管两件事 ——
         卡片左边画不画那根竖条、以及「建议起点」挑谁。
         一个都没标时 costMarked = 0：不画条、底部不多那句话、
         起点排序也退化成原来的纯完成率排序（零迁移）。 */
      const costOf = new Map();
      let costMarked = 0;
      types.forEach((t) => {
        const c = this._habitConfig(t).cost || "";
        costOf.set(t, c);
        if (c) costMarked += 1;
      });

      const nodeState = new Map();
      types.forEach((t) => {
        const cfg = this._habitConfig(t);
        /* 开始日期还没到：它自己都还没轮到 */
        if (this._habitOffState(cfg, todayKey) < 0) {
          nodeState.set(t, "wait");
          return;
        }
        if (achieved.get(t)) {
          nodeState.set(t, "ok");
          return;
        }
        /* 前置**一个都没**达标 = 链条还没走到这，暂不判它「未达标」 */
        const pres = preOf(t).filter((p) => pos.has(p));
        if (pres.length && pres.every((p) => !achieved.get(p))) {
          nodeState.set(t, "wait");
          return;
        }
        nodeState.set(t, "miss");
      });
      /* 边的三态：通（前置达标、目标也达标）／弱（前置达标但目标没跟上，
         代表「这一步没接上」）／断（前置自己没达标，代表「链条还没走到这」） */
      const edgeState = (p, t) =>
        !achieved.get(p) ? "cut" : achieved.get(t) ? "ok" : "weak";
      /* 当前卡点：顺着链往下走，第一个「前置达标、目标没跟上」的节点。
         层号小的先算（就是链条靠前的那些），同层按习惯配置顺序取头一个 ——
         只挂一枚：它才是现在真正该啃的那一步。 */
      let blockAt = "";
      types
        .map((t, i) => ({ t, i, layer: layerOf.get(t) || 0 }))
        .sort((a, b) => a.layer - b.layer || a.i - b.i)
        .some((o) => {
          const t = o.t;
          if (achieved.get(t) || nodeState.get(t) !== "miss") return false;
          if (!preOf(t).some((p) => pos.has(p) && achieved.get(p))) return false;
          blockAt = t;
          return true;
        });

      /* 起点列里最好啃的那个 = 建议起点（阻力最小的一步）。
         只有一个起点时不标 —— 「起点」本身就是它，再挂一枚「建议」是废话。
         「还没轮到」的不参选：推荐一个前置都还没通的东西，正好跟这张图
         「先做阻力最小的那一步」的意思反着来。

         排序是「胜于易胜」：**先挑维持成本低的**（机制 / 被动 / 半被动 —— 设一次
         就不用管的那种），同档再比近 30 天完成率。理由：完成率高只说明这段日子
         你扛住了；成本低才说明这一步不靠意志力，往后也不太会崩。一个都没标成本档时
         这一层全部相等，就退化成原来的纯完成率排序。 */
      const roots = cols[0] || [];
      const rate30 = new Map();
      types.forEach((t) => rate30.set(t, this._habitRate30(t)));
      let bestRoot = "";
      if (roots.length > 1) {
        roots.forEach((t) => {
          if (nodeState.get(t) === "wait") return;
          const r = rate30.get(t);
          if (r == null) return;
          if (!bestRoot) {
            bestRoot = t;
            return;
          }
          const tl = HABIT_COST_LOW[costOf.get(t)] ? 1 : 0;
          const bl = HABIT_COST_LOW[costOf.get(bestRoot)] ? 1 : 0;
          if (tl > bl || (tl === bl && r > rate30.get(bestRoot))) bestRoot = t;
        });
      }

      /* —— 连线层 —— */
      const R = 9;
      /* 一张卡上可能挂着好几条边（「早睡」既靠喝水也靠冥想）。都落在
         同一点的话箭头会叠成一个疙瘩，所以沿卡片上 / 下边缘**错开**：
         左右各留 14px 余量，再按条数均分。 */
      const SPREAD = 14;
      const spreadX = (card, i, n) => {
        const c = card.x + CHAIN_CARD_W / 2;
        if (n <= 1) return c;
        const step = Math.min(13, (SPREAD * 2) / (n - 1));
        return c + (i - (n - 1) / 2) * step;
      };
      /* 先算出「谁连谁」，顺便给每条边排好两头的序号 —— 画线时才知道错开多少 */
      const edges = [];
      const inIdx = new Map();
      const outIdx = new Map();
      types.forEach((t) => {
        /* 入口序号按「前置节点从左到右」排：左边的父节点接左侧端口，
           右边的父节点接右侧端口，两条线进同一个目标时不会在门口打结。 */
        const list = preOf(t)
          .filter((p) => pos.has(p))
          .sort((a, b) => pos.get(a).x - pos.get(b).x);
        inIdx.set(t, list);
        list.forEach((p) => {
          if (!outIdx.has(p)) outIdx.set(p, []);
          outIdx.get(p).push(t);
        });
      });
      /* 出口同理：一个习惯分给多个下游时，按下游从左到右分配端口。 */
      outIdx.forEach((list) =>
        list.sort((a, b) => pos.get(a).x - pos.get(b).x)
      );
      types.forEach((t) => {
        const b = pos.get(t);
        if (!b) return;
        const ins = inIdx.get(t) || [];
        ins.forEach((p, i) => {
          edges.push({
            from: p,
            to: t,
            inI: i,
            inN: ins.length,
            outI: (outIdx.get(p) || []).indexOf(t),
            outN: (outIdx.get(p) || []).length,
            far: (layerOf.get(t) || 0) - (layerOf.get(p) || 0) > 1,
            /* 这条边通没通：画线时按它换样式 */
            state: edgeState(p, t),
          });
        });
      });
      /* 圆角折线：给出一串拐点，自动在每个直角处倒一个 R 像素的小圆角。
         直连、同列直落、就近通道、最右走廊四种走法都只需给拐点，
         不用再各写一长串 SVG 命令，方向左右也不容易写反。 */
      const fmtCoord = (v) => Math.round(v * 100) / 100;
      const roundedPath = (points) => {
        const pts = [];
        points.forEach((p) => {
          const last = pts[pts.length - 1];
          if (
            !last ||
            Math.abs(last.x - p.x) > 0.01 ||
            Math.abs(last.y - p.y) > 0.01
          ) {
            pts.push({ x: fmtCoord(p.x), y: fmtCoord(p.y) });
          }
        });
        /* 共线的中间点没必要保留（同向直行合成一段） */
        for (let i = pts.length - 2; i >= 1; i--) {
          const a = pts[i - 1];
          const b = pts[i];
          const c = pts[i + 1];
          const cross =
            (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
          if (Math.abs(cross) < 0.001) pts.splice(i, 1);
        }
        if (pts.length < 2) return "";
        let d = `M ${pts[0].x} ${pts[0].y}`;
        let lastX = pts[0].x;
        let lastY = pts[0].y;
        for (let i = 1; i < pts.length - 1; i++) {
          const prev = pts[i - 1];
          const cur = pts[i];
          const next = pts[i + 1];
          const inLen =
            Math.abs(cur.x - prev.x) + Math.abs(cur.y - prev.y);
          const outLen =
            Math.abs(next.x - cur.x) + Math.abs(next.y - cur.y);
          const r = Math.min(R, inLen / 2, outLen / 2);
          if (r < 0.01) {
            if (Math.abs(cur.x - lastX) > 0.01 || Math.abs(cur.y - lastY) > 0.01) {
              d += ` L ${cur.x} ${cur.y}`;
              lastX = cur.x;
              lastY = cur.y;
            }
            continue;
          }
          const bx = cur.x + ((prev.x - cur.x) * r) / inLen;
          const by = cur.y + ((prev.y - cur.y) * r) / inLen;
          const ax = cur.x + ((next.x - cur.x) * r) / outLen;
          const ay = cur.y + ((next.y - cur.y) * r) / outLen;
          const sx = fmtCoord(bx);
          const sy = fmtCoord(by);
          if (Math.abs(sx - lastX) > 0.01 || Math.abs(sy - lastY) > 0.01) {
            d += ` L ${sx} ${sy}`;
          }
          const ex = fmtCoord(ax);
          const ey = fmtCoord(ay);
          d += ` Q ${cur.x} ${cur.y} ${ex} ${ey}`;
          lastX = ex;
          lastY = ey;
        }
        const tail = pts[pts.length - 1];
        if (
          Math.abs(tail.x - lastX) > 0.01 ||
          Math.abs(tail.y - lastY) > 0.01
        ) {
          d += ` L ${tail.x} ${tail.y}`;
        }
        return d;
      };
      const pathOf = (a, b, lane, x1, x2) => {
        const y1 = a.y + CHAIN_CARD_H;
        const y2 = b.y;
        /* 箭头本身占 6px，线画到箭头根部就收，别从箭尖里穿出来 */
        const ay = y2 - 6;
        if (!lane) {
          if (Math.abs(x2 - x1) < 1) {
            return roundedPath([
              { x: x1, y: y1 },
              { x: x2, y: ay },
            ]);
          }
          const midY = y1 + (y2 - y1) / 2;
          return roundedPath([
            { x: x1, y: y1 },
            { x: x1, y: midY },
            { x: x2, y: midY },
            { x: x2, y: ay },
          ]);
        }
        /* 跨层连线（隔了一层以上）：先落到本层下方的空档，再走一条
           不穿过中间层卡片的竖向通道，最后从目标卡片上方进入。
           通道就在父 / 子附近时只用拐两次，比绕整张图最右侧短得多。 */
        const yOut = y1 + CHAIN_ROW_GAP / 2;
        const yIn = y2 - CHAIN_ROW_GAP / 2;
        if (Math.abs(lane - x1) < 0.5) {
          return roundedPath([
            { x: x1, y: y1 },
            { x: lane, y: yIn },
            { x: x2, y: yIn },
            { x: x2, y: ay },
          ]);
        }
        if (Math.abs(lane - x2) < 0.5) {
          return roundedPath([
            { x: x1, y: y1 },
            { x: x1, y: yOut },
            { x: lane, y: yOut },
            { x: x2, y: ay },
          ]);
        }
        return roundedPath([
          { x: x1, y: y1 },
          { x: x1, y: yOut },
          { x: lane, y: yOut },
          { x: lane, y: yIn },
          { x: x2, y: yIn },
          { x: x2, y: ay },
        ]);
      };
      /* 跨层通道避让：只检查真正路过的中间层，卡片两侧各留 10px 余量。
         候选通道来自父节点出口、子节点入口、每张中间卡片的左右外侧；
         附近的几条边自动错开一个 CHAIN_LANE_GAP，不叠成一条。 */
      const LANE_CLEARANCE = 10;
      const laneBlocked = (x, fromLayer, toLayer) => {
        for (let li = fromLayer + 1; li < toLayer; li++) {
          const row = cols[li] || [];
          for (let i = 0; i < row.length; i++) {
            const p = pos.get(row[i]);
            if (!p) continue;
            if (
              x > p.x - LANE_CLEARANCE &&
              x < p.x + CHAIN_CARD_W + LANE_CLEARANCE
            ) {
              return true;
            }
          }
        }
        return false;
      };
      const usedLanes = [];
      const pickLane = (x1, x2, fromLayer, toLayer) => {
        const bases = [x1, x2];
        for (let li = fromLayer + 1; li < toLayer; li++) {
          (cols[li] || []).forEach((t) => {
            const p = pos.get(t);
            if (!p) return;
            bases.push(p.x - LANE_CLEARANCE);
            bases.push(p.x + CHAIN_CARD_W + LANE_CLEARANCE);
          });
        }
        const candidates = [];
        bases.forEach((base) => {
          [0, -CHAIN_LANE_GAP, CHAIN_LANE_GAP].forEach((off) =>
            candidates.push(base + off)
          );
        });
        /* 最右外侧走廊兜底：万一父 / 子两侧全被中间层的卡片挡住，
           仍然有一条绝不穿卡的通道，不会画出线从卡片里穿过去。 */
        for (let k = 0; k < 24; k++) {
          candidates.push(baseWidth + 10 + k * CHAIN_LANE_GAP);
        }
        let best = null;
        candidates.forEach((x) => {
          if (x < 2) return;
          if (usedLanes.some((u) => Math.abs(u - x) < 4)) return;
          if (laneBlocked(x, fromLayer, toLayer)) return;
          const cost = Math.abs(x - x1) + Math.abs(x - x2);
          if (!best || cost < best.cost || (cost === best.cost && x < best.x)) {
            best = { x, cost };
          }
        });
        if (best) {
          usedLanes.push(best.x);
          width = Math.max(width, best.x + padX + 2);
          return best.x;
        }
        /* 理论上走不到：最右走廊永远在卡片之外。留一个安全退路。 */
        const fallback = baseWidth + 16 + usedLanes.length * CHAIN_LANE_GAP;
        usedLanes.push(fallback);
        width = Math.max(width, fallback + padX + 2);
        return fallback;
      };
      let paths = "";
      edges.forEach((e) => {
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        if (!a || !b) return;
        const x1 = spreadX(a, e.outI, e.outN);
        const x2 = spreadX(b, e.inI, e.inN);
        const ls = layerOf.get(e.from) || 0;
        const lt = layerOf.get(e.to) || 0;
        const lane = e.far ? pickLane(x1, x2, ls, lt) : 0;
        const d = pathOf(
          a,
          b,
          lane,
          x1,
          x2
        );
        const c = colorOf(e.from);
        /* 边按状态换样式：通了的照常上类型色，没接上的淡下去，断了的走灰虚线 */
        const sc =
          e.state === "cut" ? " is-cut" : e.state === "weak" ? " is-weak" : "";
        paths += `<path class="north-caltab-chain-line${sc}" style="--tt-c:${escapeHtml(
          c
        )}" d="${d}"/><path class="north-caltab-chain-arrow${sc}" style="--tt-c:${escapeHtml(
          c
        )}" d="M ${x2 - 3.6} ${b.y - 6} L ${x2} ${b.y - 0.5} L ${
          x2 + 3.6
        } ${b.y - 6} Z"/>`;
      });

      /* —— 卡片层 —— */
      const cards = types
        .map((t) => {
          const p = pos.get(t);
          if (!p) return "";
          const cfg = this._habitConfig(t);
          const label = nameOf(t);
          const color = colorOf(t);
          const { days } = this._habitYearData(t, new Date().getFullYear());
          const streak = this._habitStreak(days, new Date().getFullYear(), cfg);
          const r = rate30.get(t);
          const isRoot = (layerOf.get(t) || 0) === 0;
          const isBest = t === bestRoot;
          const isBlock = t === blockAt;
          const ns = nodeState.get(t) || "miss";
          /* 徽标位只挂一个角色：「当前卡点」比「起点 / 建议起点」更该被看见 */
          const badge = isBlock
            ? `<span class="north-caltab-chain-badge is-block">当前卡点</span>`
            : isBest
              ? `<span class="north-caltab-chain-badge is-best">建议起点</span>`
              : isRoot
                ? `<span class="north-caltab-chain-badge">起点</span>`
                : "";
          const nsText =
            ns === "ok" ? "本期已达标" : ns === "wait" ? "还没轮到" : "本期未达标";
          /* 维持成本档：卡片左边那根竖条。没标注的不画 —— 竖条只是「设定」，
             和上面那串数字（事实）分开说，所以挂在 tooltip 最后 */
          const cost = costOf.get(t);
          const tip = `${label} · ${habitGoalText(cfg)} · 连续 ${streak.n} ${
            streak.unit
          }${r == null ? "" : ` · 近 30 天 ${r}%`} · ${nsText}${
            cost ? ` · 维持成本：${HABIT_COST_LABEL[cost]}` : ""
          }`;
          return `<div class="north-caltab-chain-card is-${ns}${
            cost ? ` is-cost-${HABIT_COST_LEVEL[cost]}` : ""
          }${pick === t ? " is-pick" : ""}${isBest ? " is-best" : ""}${
            isBlock ? " is-block" : ""
          }" style="left:${
            p.x
          }px;top:${p.y}px;--tt-c:${escapeHtml(
            color
          )}" data-caltab-chainpick="${escapeHtml(t)}" data-tip="${escapeHtml(
            tip
          )}">
                <div class="north-caltab-chain-chead">
                    <span class="north-caltab-chain-cname">${escapeHtml(label)}</span>
                    ${badge}
                </div>
                <div class="north-caltab-chain-cmeta"><span>连续 <b>${
                  streak.n
                }</b> ${streak.unit}</span><span>近 30 天 <b>${
                  r == null ? "—" : r + "%"
                }</b></span></div>
                <div class="north-caltab-chain-cgoal">${escapeHtml(
                  habitGoalText(cfg)
                )}</div>
            </div>`;
        })
        .join("");

      return `<div class="north-caltab-chain${edit ? " is-edit" : ""}">
            ${head}
            ${panel}
            <div class="north-caltab-chain-canvas">
                <div class="north-caltab-chain-stage" style="width:${width}px;height:${height}px">
                    <svg class="north-caltab-chain-lines" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${paths}</svg>
                    ${cards}
                </div>
            </div>
            ${
              edgeCount
                ? `<div class="north-caltab-chain-foot">从上往下读：上面是前置，下面是它撑起来的目标。卡片灰一点 = 这期还没达标，最淡的 = 前置还没通、还没轮到它。<br>实线 = 这一环接上了（越淡 = 目标还没跟上），灰虚线 = 前置自己没达标、链条还没走到这。「建议起点」是起点里阻力最小的那个 —— 先啃它；「当前卡点」是顺着链第一个接不上的地方 —— 现在就堵在这。</div>`
                : `<div class="north-caltab-chain-note">点右上角「编辑关系」，先给一个总也养不成的习惯挑几个前置习惯。箭头从上指向下：上面先立住，下面才立得住。</div>`
            }
            ${
              /* 成本档那根竖条的解释只在**真有人标注**时才出现：
                 没标注的人不该被一段用不上的说明打扰（告示牌原则） */
              edgeCount && costMarked
                ? `<div class="north-caltab-chain-foot">卡片左边那根竖条 = 这一步的维持成本：绿 = 机制 / 被动（设一次就不用管），青 = 半被动（挂在几乎必然发生的触发上），灰 = 主动（每次都要自己扛）—— 没标的不画。「建议起点」优先挑成本低的那几个：先用省力的一步把链撑住，比先啃最难的划算。</div>`
                : ""
            }
        </div>`;
    }

    /* 某习惯在指定窗口里的每日表现：跨年窗口把涉及的那几年数据合起来。
       _habitYearData 一次只给一年，而 _habitRowsByDate 已经按年做了缓存，
       所以跨年最多多走一两次分组，不贵。合计（条数 / 时长）只数窗口内的日子 ——
       卡片头上那行「N 条 · 共 X」说的就是「这一段里有多少」，与窗口对得上。 */
    _habitRangeData(type, win) {
      const days = {};
      for (let y = win.start.getFullYear(); y <= win.end.getFullYear(); y++) {
        Object.assign(days, this._habitYearData(type, y).days);
      }
      let totalCnt = 0;
      let totalMin = 0;
      const len = Math.round((win.end - win.start) / 86400000) + 1;
      for (let i = 0; i < len; i++) {
        const r = days[this._calKey(new Date(win.start.getTime() + i * 86400000))];
        if (!r) continue;
        totalCnt += r.cnt || 0;
        totalMin += r.min || 0;
      }
      return { days, totalCnt, totalMin };
    }

    /* 一年的「日期 → 带时长的行」算一次缓存起来，几个习惯共用。
       _calDayRows 的结果与类型无关（它按整天的记录顺序算时长），所以没必要
       每个习惯各算一遍；缓存的失效靠两个身份判断：年份 + 数据数组本身
       （数据一重拉就是新数组，_calSourceRecords() 返回的引用会变）。 */
    _habitRowsByDate(year) {
      const src = this._calSourceRecords() || [];
      /* 缓存身份三家：年份 + 数据数组本身 + 当前时间计算模式。
         时长口径跟着模式走，换了模式必须整份重算，不能沿用上一套。 */
      const mode = this._timeCalcMode();
      const cache = this._habitRowsCache;
      if (cache && cache.year === year && cache.src === src && cache.mode === mode) {
        return cache.map;
      }
      const byDate = this._groupByDate(src);
      const map = {};
      for (let m = 0; m < 12; m++) {
        const dim = new Date(year, m + 1, 0).getDate();
        for (let d = 1; d <= dim; d++) {
          const key = this._calKey(new Date(year, m, d));
          const all = byDate[key];
          if (all && all.length) map[key] = this._calDayRows(all);
        }
      }
      this._habitRowsCache = { year, src, mode, map };
      return map;
    }

    /* 一段内容里挑出「该记几个」的那批数字。
       与指标同一套取词规则，但多切一刀「句读」：配了命中词就只看**第一个命中词
       所在的那一小句** —— 「跑步 5 公里，拉伸 3 分钟」只读跑步那半句，
       不然后面那件事的数字会被一起卷进来（写手账时一行里记两件事太常见了）。
       那一小句里一个数字都没有，才退回整条内容（这样没配命中词时也能整条读）。 */
    _habitNumbersIn(text, kws) {
      const s = String(text == null ? "" : text);
      if (!s) return [];
      if (kws && kws.length) {
        let at = -1;
        kws.forEach((k) => {
          const i = s.indexOf(k);
          if (i >= 0 && (at < 0 || i < at)) at = i;
        });
        if (at >= 0) {
          const rest = s.slice(at, at + 40);
          /* 第一个句读（中英标点都算）就是「这一件事情」的边界 */
          const cut = rest.search(/[，。；！？,;!?、\n\r]/);
          const slice = cut >= 0 ? rest.slice(0, cut) : rest;
          const got = this._metricNumbers(slice);
          if (got.length) return got;
        }
      }
      return this._metricNumbers(s);
    }

    /* 一条记录给「数字次数」口径贡献几次：内容里的数字按 pick 合并。
       一个数字都抽不到 → 0 次（它确实没说自己做了几个）。
       上限与目标值同档（99999），免得一条手滑写成「第 20261008 天」把统计撑爆。 */
    _habitRecordCount(text, kws, cfg) {
      const nums = this._habitNumbersIn(text, kws);
      if (!nums.length) return 0;
      const v = this._metricPick(nums, cfg.pick);
      if (!Number.isFinite(v) || v <= 0) return 0;
      return Math.min(99999, Math.round(v * 100) / 100);
    }

    /* 某类型一年里每天的表现：{ days: {日期键: {cnt, min}}, totalCnt, totalMin }
       时长口径就是上面那份缓存（= _calDayRows，跟着「时间计算模式」走：
       显式区间优先，结束模式算「上一条 → 本条」，开始模式算「本条 → 下一条」），
       再按类型挑出属于这个习惯的行。
       时间范围也在这里一处拦：范围外的记录直接不算 —— 热力图、连续、总计、
       周 / 月卡全都吃这份数据，改这一处就够，不会出现两套口径。
       **内容口径（命中词 / 排除词 / 数字次数）同样只在这一处拦**，理由一致。 */
    _habitYearData(type, year) {
      const cfg = this._habitConfig(type);
      const map = this._habitRowsByDate(year);
      const days = {};
      let totalCnt = 0;
      let totalMin = 0;
      /* 拆词只做一次：一年几百条记录，逐条去 split 一遍是白花的 */
      const kws = metricKw(cfg.match);
      const bad = metricKw(cfg.exclude);
      Object.keys(map).forEach((key) => {
        let cnt = 0;
        let min = 0;
        map[key].forEach((row) => {
          const t = row.record && row.record.type ? String(row.record.type).trim() : "";
          if (t !== type) return;
          if (this._habitOffState(cfg, key)) return;
          /* 内容口径：命中词（留空 = 全都要）、排除词（出现就跳过，优先于命中词） */
          const text = String((row.record && row.record.content) || "");
          if (kws.length && !kws.some((k) => text.includes(k))) return;
          if (bad.length && bad.some((k) => text.includes(k))) return;
          /* 开了「数字次数」就按内容里的数字记，否则这条记 1 次。
             时长不受影响 —— 分钟口径照旧累加。 */
          cnt += cfg.num ? this._habitRecordCount(text, kws, cfg) : 1;
          min += row.dur || 0;
        });
        if (cnt) {
          days[key] = { cnt, min };
          totalCnt += cnt;
          totalMin += min;
        }
      });
      return { days, totalCnt, totalMin };
    }

    /* 当天该习惯的「成绩值」：按次数或累计分钟（没有记录 = 0） */
    _habitDayValue(days, key, cfg) {
      const r = days[key];
      if (!r) return 0;
      return cfg.unit === "min" ? r.min || 0 : r.cnt || 0;
    }

    /* 某天在不在习惯的时间范围内：0 = 在范围内（或没设范围），
       -1 = 还没开始，1 = 已结束。日期键是 YYYY-MM-DD，字符串直接比大小就是对的。
       只用来做**展示**（压淡格子 / 改气泡）—— 统计过滤在 _habitYearData 里做。 */
    _habitOffState(cfg, key) {
      if (cfg.start && key < cfg.start) return -1;
      if (cfg.end && key > cfg.end) return 1;
      return 0;
    }

    /* 一段周期（从 start 起 len 天）的累计：合计型累计次数 / 分钟，
       天数型累计「记了几天」。未来的日子在数据里不存在，天然只数到今天。 */
    _habitPeriodSum(days, cfg, start, len) {
      let c = 0;
      for (let i = 0; i < len; i++) {
        const v = this._habitDayValue(
          days,
          this._calKey(new Date(start.getTime() + i * 86400000)),
          cfg
        );
        c += cfg.goalUnit === "days" ? (v > 0 ? 1 : 0) : v;
      }
      return c;
    }

    /* 一个周期的累计是否达标：好习惯 ≥ 目标 / 坏习惯 < 目标（没记录 = 0 也算达标） */
    _habitPeriodAchieved(cfg, cum) {
      return cfg.dir === "bad" ? cum < cfg.goal : cum >= cfg.goal;
    }

    /* 年热力格的等级（0~5）。日目标看当天值与目标的倍数（坏习惯反过来：
       达标不上色，超出才上色，超得越多越深）；周 / 月目标看周期内累计进度的
       步进带（>0 = 1、≥25% = 2、≥50% = 3、≥75% = 4、≥100% = 5）。 */
    _habitLevelOf(cfg, value, cum) {
      const g = cfg.goal || 1;
      if (cfg.period === "day") {
        if (value <= 0) return 0;
        if (cfg.dir === "bad" && value < g) return 0;
        return Math.min(5, Math.max(1, Math.ceil(value / g)));
      }
      const ratio = cum / g;
      if (ratio <= 0) return 0;
      if (ratio >= 1) return 5;
      if (ratio >= 0.75) return 4;
      if (ratio >= 0.5) return 3;
      if (ratio >= 0.25) return 2;
      return 1;
    }

    /* 周期统计（习惯卡内「本周 / 本月」两行用）。
       返回 { check: 打卡天数, total: 累计值, rate: 完成率%, miss: 未达标期数, days: 已过天数 }。
       完成率可为负、可超 100%：好习惯 = 累计 ÷ 目标（翻倍 = 200%）；
       坏习惯 = 1 - 累计 ÷ 目标（压线 = 0%，超标一倍 = -100%）。
       结算单元 = 习惯自己的周期：日目标按天结算（今天没过完不算）；
       周 / 月目标按完整周期结算，没结完的当前期只算进度、不计入未达标。
       单元比周期还长时（月习惯看「本周」行），完成率 / 未达标不适用，返回 null。 */
    _habitPeriodStats(days, cfg, pStart, pLen, now) {
      const one = 86400000;
      const t0 = new Date(now);
      t0.setHours(0, 0, 0, 0);
      const elapsed = Math.max(
        0,
        Math.min(pLen, Math.round((t0 - pStart) / one) + 1)
      );
      const val = (i) =>
        this._habitDayValue(
          days,
          this._calKey(new Date(pStart.getTime() + i * one)),
          cfg
        );
      let check = 0;
      let total = 0;
      for (let i = 0; i < elapsed; i++) {
        const v = val(i);
        if (v > 0) check += 1;
        total += v;
      }
      const goal = cfg.goal || 1;
      const ratioOf = (cum) =>
        cfg.dir === "bad" ? 1 - cum / goal : cum / goal;
      /* 天数计法的「累计」是天数（有记录 +1），不是次数 / 分钟 */
      const cumOf = (i) =>
        cfg.period !== "day" && cfg.goalUnit === "days"
          ? val(i) > 0
            ? 1
            : 0
          : val(i);

      let rate = null;
      let miss = null;
      if (cfg.period === "day") {
        /* 日目标：单元 = 天。今天还在过，只结算今天之前的日子 */
        const settled = Math.max(0, elapsed - 1);
        miss = 0;
        if (settled > 0) {
          let s = 0;
          for (let i = 0; i < settled; i++) {
            s += ratioOf(val(i));
            if (!this._habitPeriodAchieved(cfg, val(i))) miss += 1;
          }
          rate = Math.round((s / settled) * 100);
        } else {
          rate = Math.round(ratioOf(val(0)) * 100);
        }
      } else if (cfg.period === "week") {
        /* 周目标：单元 = 周。只有**完整落在本周期内**且不晚于当前周的周才结算 */
        const wkMap = new Map();
        for (let i = 0; i < elapsed; i++) {
          const d = new Date(pStart.getTime() + i * one);
          const wk = this._calKey(this._calTabWeekStartDate(d));
          if (!wkMap.has(wk)) wkMap.set(wk, { start: i, cum: 0, full: false });
          wkMap.get(wk).cum += cumOf(i);
        }
        wkMap.forEach((info) => {
          const ws = this._calTabWeekStartDate(
            new Date(pStart.getTime() + info.start * one)
          );
          info.full = ws.getTime() + 7 * one <= pStart.getTime() + pLen * one;
        });
        const curKey = this._calKey(this._calTabWeekStartDate(t0));
        let s = 0;
        let n = 0;
        miss = 0;
        wkMap.forEach((info, key) => {
          if (key === curKey || !info.full) return;
          s += ratioOf(info.cum);
          n += 1;
          if (!this._habitPeriodAchieved(cfg, info.cum)) miss += 1;
        });
        if (n > 0) rate = Math.round((s / n) * 100);
        else {
          const cur = wkMap.get(curKey);
          rate = Math.round(ratioOf(cur ? cur.cum : 0) * 100);
        }
      } else {
        /* 月目标：本周期本身就是当月，只有进度没有结算 */
        let cum = 0;
        for (let i = 0; i < elapsed; i++) cum += cumOf(i);
        rate = Math.round(ratioOf(cum) * 100);
        miss = 0;
      }
      return { check, total, rate, miss, days: elapsed };
    }

    /* 当前连续：按各自周期结算 —— 日目标数天、周目标数周、月目标数月。
       本期还没达成不算断（从上一期接着数）；坏习惯「还没超标 = 达标」。
       返回 { n, unit }，unit 是「天 / 周 / 月」，显示时直接用。 */
    _habitStreak(days, year, cfg) {
      const one = 86400000;
      if (cfg.period === "day") {
        const okDay = (d) =>
          this._habitPeriodAchieved(
            cfg,
            this._habitDayValue(days, this._calKey(d), cfg)
          );
        const t = new Date();
        t.setHours(0, 0, 0, 0);
        let cur = t;
        if (!okDay(cur)) cur = new Date(t.getTime() - one);
        let n = 0;
        /* 上限只是兜底：万一日后数据串成环，别在这里转死 */
        while (n < 4000 && okDay(cur)) {
          n += 1;
          cur = new Date(cur.getTime() - one);
        }
        return { n, unit: "天" };
      }
      if (cfg.period === "week") {
        const okWeek = (ws) =>
          this._habitPeriodAchieved(
            cfg,
            this._habitPeriodSum(days, cfg, ws, 7)
          );
        let cur = this._calTabWeekStartDate(new Date());
        if (!okWeek(cur)) cur = new Date(cur.getTime() - 7 * one);
        let n = 0;
        while (n < 400 && okWeek(cur)) {
          n += 1;
          cur = new Date(cur.getTime() - 7 * one);
        }
        return { n, unit: "周" };
      }
      /* 月目标：从本月往前数 */
      const okMonth = (y, m) => {
        const dim = new Date(y, m + 1, 0).getDate();
        return this._habitPeriodAchieved(
          cfg,
          this._habitPeriodSum(days, cfg, new Date(y, m, 1), dim)
        );
      };
      let cy = new Date().getFullYear();
      let cm = new Date().getMonth();
      if (!okMonth(cy, cm)) {
        cm -= 1;
        if (cm < 0) {
          cm = 11;
          cy -= 1;
        }
      }
      let n = 0;
      while (n < 400 && okMonth(cy, cm)) {
        n += 1;
        cm -= 1;
        if (cm < 0) {
          cm = 11;
          cy -= 1;
        }
      }
      return { n, unit: "月" };
    }

    /* 这一年里最长的一串：日目标数天、周目标数周、月目标数月 */
    _habitLongest(days, year, cfg) {
      let best = 0;
      let run = 0;
      const one = 86400000;
      if (cfg.period === "day") {
        const dim = Math.round(
          (new Date(year + 1, 0, 1) - new Date(year, 0, 1)) / one
        );
        for (let i = 0; i < dim; i++) {
          const d = new Date(year, 0, 1 + i);
          if (
            this._habitPeriodAchieved(
              cfg,
              this._habitDayValue(days, this._calKey(d), cfg)
            )
          ) {
            run += 1;
            if (run > best) best = run;
          } else {
            run = 0;
          }
        }
        return { n: best, unit: "天" };
      }
      if (cfg.period === "week") {
        /* 与年热力同一套网格起点（周日对齐），扫整年的周 */
        const gridStart = new Date(year, 0, 1);
        gridStart.setDate(gridStart.getDate() - gridStart.getDay());
        const total = Math.ceil(
          (Math.round((new Date(year, 11, 31) - gridStart) / one) + 1) / 7
        );
        for (let w = 0; w < total; w++) {
          const cum = this._habitPeriodSum(
            days,
            cfg,
            new Date(gridStart.getTime() + w * 7 * one),
            7
          );
          if (this._habitPeriodAchieved(cfg, cum)) {
            run += 1;
            if (run > best) best = run;
          } else {
            run = 0;
          }
        }
        return { n: best, unit: "周" };
      }
      for (let m = 0; m < 12; m++) {
        const dim = new Date(year, m + 1, 0).getDate();
        const cum = this._habitPeriodSum(days, cfg, new Date(year, m, 1), dim);
        if (this._habitPeriodAchieved(cfg, cum)) {
          run += 1;
          if (run > best) best = run;
        } else {
          run = 0;
        }
      }
      return { n: best, unit: "月" };
    }

    /* ============================================================
       工作台（顶栏「统计」右边那个独立段位）
       —— 参考图 1~6 那套「主页 / 热力图 / 打卡 / 曲线」的**单屏浓缩版**：
       不新增数据源、不新增设置项，全部复用习惯 / 指标视图已有的口径
       （_habitYearData / _habitConfig / _metricSeries），所以工作台上的数字
       与习惯卡、指标视图完全一致，不会各算各的。

       它跟其它段位是**同等**的：顶栏那组控件（类型筛选 / 翻页 / 今天）
       在这里一样管用 ——
         类型筛选：习惯类按「筛过的习惯名单」取，记录类按筛过的记录取；
         翻页 / 今天：挪这张「过去一年」的右端（见 _boardWindow）。

       四块（自上而下）：
         ① 今日进度   问候语 + 今天日期 + 今日习惯 / 随想两条进度 + 打开日记
                      （说的永远是「今天」，不跟着翻页走）
         ② 完成热力图 过去一年的记录热力图（条数分档），列=周、行=日→六
         ③ 习惯打卡   最近 30 天，一行一个习惯的打卡点阵 + 连续 / 完成率
         ③′ 类型分布   这一段里各类型的占比条（条数 / 占比）
         ③″ 类型时间轴 窗口右端那一天的 24 小时，按类型分段上色
         ③‴ 类型时长汇总 整段窗口里各类型累计多久，一行一条横杆
         ④ 指标走势   挑中的指标各一张小折线（复用 _metricChartSvg），整段窗口
       ============================================================ */
    /* 一串点 → **平滑曲线**的 SVG 路径（Fritsch–Carlson 单调三次插值）。
       两条折线（工作台那张「记录趋势」、统计那边的「每日走势」）共用它。

       为什么不用普通三次样条：这里画的是"当天记了几条"，
       普通样条在「0 → 尖峰 → 0」这种形状上会**拱到 0 以下**，
       画出根本不存在的负记录；单调插值按 Fritsch–Carlson 把过陡的切线
       收回来，保证不过冲 —— 该平的段就老实平着，该尖的地方照样尖。
       入参 pts 是 [{x, y}]，x 必须递增（这两处都是等距的"一天一格"）；
       出参是可以直接塞进 path 的 d。 */
    _smoothPath(pts) {
      const n = pts ? pts.length : 0;
      if (n === 0) return "";
      if (n === 1) return `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
      const dx = [];
      const slope = [];
      for (let i = 0; i < n - 1; i++) {
        const h = pts[i + 1].x - pts[i].x;
        dx.push(h);
        slope.push(h ? (pts[i + 1].y - pts[i].y) / h : 0);
      }
      /* 各点切线初值：左右差商的平均（首尾取单边） */
      const m = new Array(n);
      m[0] = slope[0];
      m[n - 1] = slope[n - 2];
      for (let i = 1; i < n - 1; i++) m[i] = (slope[i - 1] + slope[i]) / 2;
      /* 收切线：把 (a,b) 拉回半径 3 的圆内，等价于"这一段不过冲" */
      for (let i = 0; i < n - 1; i++) {
        if (slope[i] === 0) {
          m[i] = 0;
          m[i + 1] = 0;
          continue;
        }
        const a = m[i] / slope[i];
        const b = m[i + 1] / slope[i];
        const s = a * a + b * b;
        if (s > 9) {
          const t = 3 / Math.sqrt(s);
          m[i] = t * a * slope[i];
          m[i + 1] = t * b * slope[i];
        }
      }
      /* 每段两个控制点放在三等分处（标准的 Hermite → Bézier 换法） */
      let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
      for (let i = 0; i < n - 1; i++) {
        const h = dx[i];
        d +=
          ` C${(pts[i].x + h / 3).toFixed(1)} ${(pts[i].y + (m[i] * h) / 3).toFixed(1)}` +
          ` ${(pts[i + 1].x - h / 3).toFixed(1)} ${(pts[i + 1].y - (m[i + 1] * h) / 3).toFixed(1)}` +
          ` ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
      }
      return d;
    }

    _buildHabitBoardHtml() {
      const now = new Date();
      const todayKey = this._calKey(now);
      /* 合并进来的「记录统计」那一整套区块（原「统计」段位）：
         一次算完，块级 HTML 直接铺在下面 —— 它们的事件处理器都挂在
         _bindCalendarTab 上、不判断当前是哪个视图，所以搬过来照样能点。
         注意：**这些块都照算**，只是按当前分类决定铺哪几张。
          算全量是有意的 —— 这些块共享同一批中间量（周期、锚点、按天/按月计数），
          只算当前分类那几张反而要按分类重算一遍，而且切分类时还要重新走一遍
          _habitYearData / _statsTypeDurations 这些缓存之外的步骤。
          （每张卡都照算 —— 没有哪一块是"只在它自己那栏才算"的。） */
      const stats = this._buildStatsParts();
      /* 当前分类。越界 / 没设过（老会话、程序化跳转）一律回默认 ——
         BOARD_TABS 以后增删分类也不会把状态卡在空的分类上。 */
      const tab = BOARD_TAB_VALUES.indexOf(this._calTabBoardTab) >= 0
        ? this._calTabBoardTab
        : BOARD_TAB_DEFAULT;
      const tabBlocks = (BOARD_TABS.find((t) => t.value === tab) || BOARD_TABS[0]).blocks;
      const WD = ["日", "一", "二", "三", "四", "五", "六"];
      const sicon = (id) =>
        `<svg class="north-caltab-habit-sicon" viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><use xlink:href="#${id}"></use></svg>`;

      /* 顶栏那枚「全部类型」在工作台里同样管用：
         记录类的区块（随想 / 热力图 / 指标）走筛过的那份记录；
         习惯类的区块（今日习惯 / 打卡点阵）按筛过的习惯名单取，
         口径与习惯视图一致 —— 习惯只认自己那个类型的记录。 */
      const picked = this._calTabTypeFilter;
      const records = this._calTabFilteredRecords() || [];
      const types = picked && picked.size
        ? this._habitTypes().filter((t) => picked.has(t))
        : this._habitTypes();
      /* 今日进度说的永远是「今天」，与工作台看的那一段无关 */
      const ty = now.getFullYear();
      /* 这一屏看的那一段：热力图 / 打卡点阵 / 指标走势三块共用一份窗口 */
      const win = this._boardWindow();
      const toDate = new Date(
        +win.to.slice(0, 4),
        +win.to.slice(5, 7) - 1,
        +win.to.slice(8, 10)
      );
      const rangeLabel = this._metricRangeLabel(win.from, win.to);

      /* —— ① 今日进度 —— */
      const hh = now.getHours();
      const greet =
        hh < 6 ? "夜深了" : hh < 12 ? "早上好" : hh < 18 ? "下午好" : "晚上好";
      /* 今日完成的习惯数：口径与顶部总览行一致（各按自己的周期结算） */
      let todayDone = 0;
      types.forEach((t) => {
        const cfg = this._habitConfig(t);
        const { days } = this._habitYearData(t, ty);
        let ok = false;
        if (cfg.period === "day") {
          ok = this._habitPeriodAchieved(
            cfg,
            this._habitDayValue(days, todayKey, cfg)
          );
        } else if (cfg.period === "week") {
          ok = this._habitPeriodAchieved(
            cfg,
            this._habitPeriodSum(days, cfg, this._calTabWeekStartDate(now), 7)
          );
        } else {
          ok = this._habitPeriodAchieved(
            cfg,
            this._habitPeriodSum(
              days,
              cfg,
              new Date(ty, now.getMonth(), 1),
              new Date(ty, now.getMonth() + 1, 0).getDate()
            )
          );
        }
        if (ok) todayDone += 1;
      });
      /* 「随想」= 今天写下的记录条数（当前数据源 + 当前类型筛选） */
      const todayRecs = records.filter(
        (r) => r && r.date === todayKey
      );
      const todayWords = todayRecs.reduce(
        (n, r) => n + String((r && r.content) || "").length,
        0
      );
      const dayOfYear =
        Math.round(
          (new Date(now.getFullYear(), now.getMonth(), now.getDate()) -
            new Date(now.getFullYear(), 0, 1)) /
            86400000
        ) + 1;
      const habitPct = types.length
        ? Math.round((todayDone / types.length) * 100)
        : 0;
      const boardBar = (label, right, pct) =>
        `<div class="north-caltab-board-bar">
            <span class="north-caltab-board-bar-lab">${escapeHtml(label)}</span>
            <span class="north-caltab-board-bar-val">${escapeHtml(right)}</span>
            <div class="north-caltab-board-track"><i style="width:${Math.max(
              0,
              Math.min(100, pct)
            )}%"></i></div>
        </div>`;
      const progressHtml = `<div class="north-caltab-board-card north-caltab-board-progress">
            <div class="north-caltab-board-prog-main">
                <div class="north-caltab-board-greet">${greet}</div>
                <div class="north-caltab-board-date">${now.getMonth() + 1} 月 ${now.getDate()} 日</div>
                <div class="north-caltab-board-sub">星期${WD[now.getDay()]} · 今年第 ${dayOfYear} 天</div>
                <div class="north-caltab-board-chips">${
                  types.length
                    ? types
                        .map((t) => {
                          const cfg = this._habitConfig(t);
                          const color = this._colorOf(t) || DEFAULT_TYPE_COLOR;
                          return `<span class="north-caltab-board-chip" style="--tt-c:${escapeHtml(
                            color
                          )}"><i></i>${escapeHtml(cfg.alias || t)}</span>`;
                        })
                        .join("")
                    : `<span class="north-caltab-board-chip is-off">还没有习惯</span>`
                }</div>
            </div>
            <div class="north-caltab-board-prog-side">
                ${boardBar("今日习惯", `${todayDone} / ${types.length} 项`, habitPct)}
                ${boardBar(
                  "随想",
                  `${todayWords} 字`,
                  Math.min(100, (todayWords / 200) * 100)
                )}
                <button class="north-caltab-board-diary" type="button" data-caltab-act="todaydiary">${sicon(
                  "iconCalendar"
                )}打开今天的日记</button>
            </div>
        </div>`;

      /* —— ② 记录趋势 / 本期 vs 上期：**最近 7 天**（右端 = 当前锚点） ——
         习惯是按周读的：七天一屏，每天一个点看得清，这一周的起伏也看得出来。
         原来按一年铺，365 个点挤成一条几乎贴地的直线，什么也读不出来
         （日历热力图那张更空，已整个去掉）。
         一年的逐日表仍然留着，但**只给「连续天数」用** —— 连续得看长一点，
         只看七天的话「最长连续」永远在 7 以内，那个数就没意义了。 */
      const heatFrom = new Date(
        toDate.getFullYear(),
        toDate.getMonth(),
        toDate.getDate() - 364
      );
      const heatFromKey = this._calKey(heatFrom);
      const heatCount = {};
      records.forEach((r) => {
        if (!r || !r.date) return;
        if (r.date < heatFromKey || r.date > win.to) return;
        heatCount[r.date] = (heatCount[r.date] || 0) + 1;
      });
      /* 这张卡真正看的那七天（含锚点那天），以及紧挨在它前面的七天 ——
         上期与本期**等长且相邻**，两个数才谈得上可比。 */
      const dayAgo = (n) =>
        this._calKey(new Date(toDate.getTime() - n * 86400000));
      const weekKeys = [];
      const prevWeekKeys = [];
      for (let i = 6; i >= 0; i--) weekKeys.push(dayAgo(i));
      for (let i = 13; i >= 7; i--) prevWeekKeys.push(dayAgo(i));
      const totalCnt = weekKeys.reduce((s, k) => s + (heatCount[k] || 0), 0);
      const recordDays = weekKeys.filter((k) => heatCount[k]).length;
      const prevDaySet = new Set();
      let prevTotalCnt = 0;
      prevWeekKeys.forEach((k) => {
        const c = heatCount[k] || 0;
        if (!c) return;
        prevTotalCnt += c;
        prevDaySet.add(k);
      });
      const prevRecordDays = prevDaySet.size;
      const weekLabel = this._metricRangeLabel(weekKeys[0], weekKeys[6]);
      /* —— 折线趋势：这七天**每天**记了多少，**一个习惯一条曲线** ——
         版式照参考图：多条平滑曲线 + 淡色面积 + 每天一个圆点 + 顶部图例。
         颜色跟着类型色走，一眼看出"哪个习惯这周勤、哪个荒了"。
         （原先是一条总曲线 / 再早是一张日历热力图，都只给"总共多少"，分不出习惯。） */
      /* 逐日取数：把下面 ③ 打卡点阵那套「按年合并」的取法搬上来共用 ——
         同一段数据两个块读，别再各写一份。 */
      const spanDays = 30;
      const boardDayKeys = [];
      for (let i = spanDays - 1; i >= 0; i--) {
        boardDayKeys.push(
          this._calKey(new Date(toDate.getTime() - i * 86400000))
        );
      }
      /* 近 30 天可能跨到去年（1 月初）：把涉及的年份的数据并起来，
         否则年初那几天在工作台上会凭空变成「没记录」。 */
      const boardYears = [];
      const y0 = +boardDayKeys[0].slice(0, 4);
      const y1 = +boardDayKeys[boardDayKeys.length - 1].slice(0, 4);
      for (let y = y0; y <= y1; y++) boardYears.push(y);
      const boardDaysOf = (t) => {
        const merged = {};
        boardYears.forEach((y) => {
          Object.assign(merged, this._habitYearData(t, y).days);
        });
        return merged;
      };
      /* 一个习惯一条曲线：纵轴是**当天记了几条**（raw.cnt）——
         不管习惯的单位是次数还是分钟，"记了几条"在习惯之间才可比；
         按分钟画的话次数型与分钟型会挤在同一根轴上互相打架。 */
      const trendSeries = types.map((t) => {
        const cfg = this._habitConfig(t);
        const days = boardDaysOf(t);
        return {
          name: cfg.alias || t,
          color: this._colorOf(t) || DEFAULT_TYPE_COLOR,
          pts: weekKeys.map((k) => ({ key: k, cnt: (days[k] && days[k].cnt) || 0 })),
        };
      });
      const trendDays = weekKeys.length;
      const trendMax = Math.max(
        1,
        ...trendSeries.flatMap((s) => s.pts.map((p) => p.cnt))
      );
      /* 画布比统计那条走势**高不少**（1000×330，那条是 1000×200）：
         只有七个点，铺在原来的扁画布里是一条几乎没起伏的线；
         做高之后曲线有起伏的余地，也正好和右边那栏卡片自然等高
         （两栏的等高由 CSS 的 align-items: stretch 兜底）。 */
      const TW = 1000;
      const TH = 330;
      const padT = 24;
      const padB = 46;
      const plotH = TH - padT - padB;
      /* 叫 txOf / tyOf 而不是 tx / ty：这个方法里 `ty` 已经是"今年"（today year）了，
         撞名会直接把整段编译掉 —— 别再改回来。
         **左右各留 padX**：第一个点和最后一个点正好压在 0 和 1000 上的话，
         圆点会被卡片边缘裁掉一半（上一版就是这个问题）。 */
      const padX = 18;
      const txOf = (i) =>
        padX + (trendDays > 1 ? ((TW - padX * 2) * i) / (trendDays - 1) : (TW - padX * 2) / 2);
      const tyOf = (c) => padT + plotH - (plotH * c) / trendMax;
      let tickStep;
      if (trendMax <= 5) tickStep = 1;
      else if (trendMax <= 10) tickStep = 2;
      else tickStep = Math.ceil(trendMax / 5);
      let trendGrid = "";
      for (let v = tickStep; v <= trendMax; v += tickStep) {
        trendGrid += `<line x1="0" y1="${tyOf(v).toFixed(1)}" x2="${TW}" y2="${tyOf(
          v
        ).toFixed(
          1
        )}" stroke="var(--b3-border-color)" stroke-dasharray="4 5" stroke-width="1" opacity="0.55"/>`;
        trendGrid += `<text x="6" y="${(tyOf(v) - 5).toFixed(
          1
        )}" class="north-caltab-board-trend-axis">${v}</text>`;
      }
      /* 七天里**一条都没记**的习惯不出曲线：它的"曲线"是一条贴在 y=0 上的直线，
         和坐标轴糊在一起，颜色刺一点的（红）还会被当成底线本身。
         图例说的是"图上有哪几条线"，所以一并摘掉；哪个习惯这周荒了，
         看下面那张 30 天点阵（全习惯都在，一条不省）。
         命中区提示里仍然列它 —— 那天确实是 0 条，这是事实，不删。 */
      const trendShown = trendSeries.filter((s) => s.pts.some((p) => p.cnt > 0));
      /* 曲线，不是折线：点与点之间走平滑插值（见 _smoothPath 的注释）。
         **一条曲线一个习惯**；面积走渐变（参考图"丝滑"的关键：贴着曲线是淡实色、
         往基线淡到接近透明），多条叠在一起也不糊。 */
      /* 渐变 id 带渲染序号：工作台每次交互都整段重画，旧 SVG 虽被换掉，
         序号照样递增，重号永远不会发生。 */
      this._boardTrendSeq = (this._boardTrendSeq || 0) + 1;
      const trendPaths = trendShown.map((s) => {
        const line = this._smoothPath(
          s.pts.map((p, i) => ({ x: txOf(i), y: tyOf(p.cnt) }))
        );
        const area =
          trendDays > 1
            ? line +
              ` L${txOf(trendDays - 1).toFixed(1)},${tyOf(0).toFixed(1)}` +
              ` L${txOf(0).toFixed(1)},${tyOf(0).toFixed(1)} Z`
            : "";
        return { ...s, line, area };
      });
      /* 一条曲线一个 linearGradient（默认 objectBoundingBox：从曲线所在高度淡到基线）。
         顶档浓度别超过 0.3 —— 深色主题下同样的 alpha 会被放大，抢内容的戏。 */
      const trendDefs = trendPaths
        .map(
          (s, i) =>
            `<linearGradient id="tt-board-trend-g${this._boardTrendSeq}-${i}" x1="0" y1="0" x2="0" y2="1">` +
            `<stop offset="0%" stop-color="${escapeHtml(s.color)}" stop-opacity="0.3"/>` +
            `<stop offset="100%" stop-color="${escapeHtml(s.color)}" stop-opacity="0.02"/>` +
            `</linearGradient>`
        )
        .join("");
      const trendCurves = trendPaths
        .map(
          (s, i) =>
            `<path d="${s.area}" class="north-caltab-board-trend-area" style="fill:url(#tt-board-trend-g${this._boardTrendSeq}-${i})"/><path d="${s.line}" class="north-caltab-board-trend-line" style="stroke:${escapeHtml(
              s.color
            )}"/>`
        )
        .join("");
      /* 圆点提示：习惯名 · 那天 · 几条。0 条写"暂无记录"不写"0 条记录" ——
         0 是事实，但"暂无记录"更像人话（统计视图同款口径）。
         可见圆点和下面的透明命中圆共用它，别各写一份（会漂移）。 */
      const dotTip = (s, p) =>
        `${s.name} · ${p.key} · ${
          p.cnt > 0 ? `${p.cnt} ${this._calUnit()}` : "暂无记录"
        }`;
      /* 圆点：七天 × 每个习惯一个，颜色跟各自的曲线走。
         **描边环，不是实心点**：环里填卡片背景色，压在面积上、曲线上都干净，
         两种主题下都不抢眼（参考图就是这个画法）；描边色按习惯内联。 */
      const trendDots = trendPaths
        .map((s) =>
          s.pts
            .map(
              (p, i) =>
                `<circle cx="${txOf(i).toFixed(1)}" cy="${tyOf(p.cnt).toFixed(
                  1
                )}" r="4" class="north-caltab-board-trend-dot" style="stroke:${escapeHtml(
                  s.color
                )}" data-tip="${escapeHtml(dotTip(s, p))}"/>`
            )
            .join("")
        )
        .join("");
      /* 命中区：一天一条**竖带**（盖住整列），点一下 = 把类型时间轴钉到那天。
         提示里把当天各习惯的条数都列出来（"这天大家都干了多少"的总览）。
         它渲染在圆点**下面**：鼠标在列里空白处 = 总览，落在圆点上 =
         上面那层透明命中圆接管，显示单习惯 —— 两层各管一段，互不抢。 */
      const trendHits = weekKeys
        .map((key, i) => {
          const w =
            trendDays > 1 ? (TW - padX * 2) / (trendDays - 1) : TW - padX * 2;
          const lines = trendSeries
            .map((s) => `${s.name} ${s.pts[i].cnt} ${this._calUnit()}`)
            .join(" · ");
          return `<rect x="${(txOf(i) - w / 2).toFixed(1)}" y="${padT - 10}" width="${w.toFixed(
            1
          )}" height="${plotH + 20}" fill="transparent" data-tip="${escapeHtml(
            `${key} · ${lines || "暂无记录"}`
          )}" data-caltab-act="boardday" data-caltab-day="${key}"/>`;
        })
        .join("");
      /* 每个圆点再罩一层**透明命中圆**（SVG 最顶层，盖住竖带）：
         竖带盖住整列，圆点自己的"单习惯"提示被压在下面永远出不来 ——
         用户截图报过"鼠标移到哪个习惯就该显示哪个，而不是显示全部"。
         命中圆比可见圆点大（r=10，与统计视图 .north-caltab-stats-hit 同款），
         悬浮它 = 那条习惯那天的提示；点击属性与竖带相同
         （点圆点也等于点那天，照常钉住时间轴）。
         相邻天的圆心距约 160（viewBox 单位），半径 10 不会互相盖。 */
      const trendDotHits = trendPaths
        .map((s) =>
          s.pts
            .map(
              (p, i) =>
                `<circle cx="${txOf(i).toFixed(1)}" cy="${tyOf(p.cnt).toFixed(
                  1
                )}" r="10" fill="transparent" class="north-caltab-board-trend-dothit" data-tip="${escapeHtml(
                  dotTip(s, p)
                )}" data-caltab-act="boardday" data-caltab-day="${p.key}"/>`
            )
            .join("")
        )
        .join("");
      /* 底部日期标签：七天就**每天标一个**（M/D，与参考图一致）。
         首尾贴边改左 / 右对齐，免得被 viewBox 裁掉。 */
      const trendXLabels = weekKeys
        .map((key, i) => {
          const m = key.match(/^\d{4}-(\d{2})-(\d{2})$/);
          const side = i === 0 ? "start" : i === trendDays - 1 ? "end" : "middle";
          return `<text x="${txOf(i).toFixed(
            1
          )}" y="${TH - padB + 24}" text-anchor="${side}" class="north-caltab-board-trend-axis">${+m[1]}/${+m[2]}</text>`;
        })
        .join("");
      /* 图例：颜色点 + 习惯名（有别名用别名），跟曲线一一对应
         （全零的习惯已摘掉，见上面 trendShown 的注释） */
      const trendLegend = trendShown
        .map(
          (s) =>
            `<span class="north-caltab-board-trend-leg"><i style="background:${escapeHtml(
              s.color
            )}"></i>${escapeHtml(s.name)}</span>`
        )
        .join("");
      /* 连续天数：**故意看整年**（heatCount 是一整年的逐日表），
         不吃上面那七天 —— 只看七天的话最长连续永远 ≤ 7，那个数就白报了。
         卡底那行会写上「自 X月X日」，所以读者知道它看的是更长的一段。 */
      let curStreak = 0;
      let bestStreak = 0;
      /* 两段连续各自的**日期**也留着：数字卡下面那行说明要用
         （「自 10月13日」「10月12日 ~ 10月13日」）—— 只报一个天数太干。 */
      let bestFromKey = "";
      let bestToKey = "";
      let curStartKey = "";
      {
        let run = 0;
        let prevMs = 0;
        let runStartKey = "";
        Object.keys(heatCount)
          .sort()
          .forEach((k) => {
            const t = new Date(k + "T00:00:00").getTime();
            if (prevMs && Math.round((t - prevMs) / 86400000) === 1) run += 1;
            else {
              run = 1;
              runStartKey = k;
            }
            prevMs = t;
            if (run > bestStreak) {
              bestStreak = run;
              bestFromKey = runStartKey;
              bestToKey = k;
            }
          });
        /* 「当前连续」从窗口右端往前数，不越出这张图 */
        const cur = new Date(toDate);
        if (!heatCount[this._calKey(cur)]) cur.setDate(cur.getDate() - 1);
        while (
          heatCount[this._calKey(cur)] &&
          this._calKey(cur) >= heatFromKey &&
          curStreak < 4000
        ) {
          curStreak += 1;
          /* 一路往前数，**最后**赋上的那个就是这一段最早的一天 */
          curStartKey = this._calKey(cur);
          cur.setDate(cur.getDate() - 1);
        }
      }
      const shortDay = (key) => {
        const m = String(key || "").match(/^\d{4}-(\d{2})-(\d{2})$/);
        return m ? `${+m[1]}月${+m[2]}日` : "";
      };
      /* —— 右边那张卡：九块 3×3 ——
         三行各有说法：上行"记了多少"（条数 / 天数 / 日均），
         中行"最好一天与连续性"（单日最多 / 当前连续 / 最长连续），
         下行"习惯的面"（追踪 / 活跃 / 记录最多）。
         每块同一套读法（与 6 张数字卡一致）：名目 → 大数字 → 一行灰字上下文。
         前两块带环比徽标；**连续不做环比**（"连续多几天"没有意义），
         上下文是"自哪天起 / 出现在哪一段"—— 这是这两个数唯一的读法。
         **格子只有 ~60px 宽，块内单位一律用短词**（条 / 天 / 个，不写"条记录"）：
         名目里已经写了"记录条数"，不缺信息；长单位会把数字挤到下一行。
         上下文只写一行说得清的：徽标或日期段已经说清的事不另写一句
         "比上一周期增加 N"—— 同一件事写两遍是啰嗦。
         环比 = (本期 − 上期) / 上期；**上期为 0 时不写百分比**（除零没有意义），
         改写成「环比 +N」；两期都空不挂徽标，上下文那行直接说"都还是空的"。 */
      /* 日均：按这七天平摊（一位小数；整数不带 .0，7 条就是"1"不是"1.0"） */
      const avgCnt = Math.round((totalCnt / 7) * 10) / 10;
      /* 单日最多：这七天里条数最凶的那天（并列取最早的那天） */
      let peakCnt = 0;
      let peakKey = "";
      weekKeys.forEach((k) => {
        const c = heatCount[k] || 0;
        if (c > peakCnt) {
          peakCnt = c;
          peakKey = k;
        }
      });
      /* 记录最多：这七天条数最多的习惯（并列取 types 里靠前的）；
         别名优先 —— 习惯卡上显示的就是别名，这里要对得上。 */
      const habitWeekSum = (s) => s.pts.reduce((sum, p) => sum + p.cnt, 0);
      const topHabit = trendSeries.reduce(
        (best, s) => (best && habitWeekSum(best) >= habitWeekSum(s) ? best : s),
        null
      );
      /* 块内短单位：条 / 篇（docs 源）。只在这张卡里用 —— 宽版面
         （趋势卡头、提示）照样写全"条记录"。 */
      const unitShort = this._calUnit().replace(/(记录|文档)$/, "");
      /* 卡头下那一行小字：把"本期 / 上期"到底是哪几天写出来 ——
         环比徽标和"上周期 N"比的到底是哪两段，看这行就不用猜。
         日期用 M/D 短式（与折线图轴标签同一套），一行放得下；
         内容随翻页走（weekKeys / prevWeekKeys 都是这一屏的窗口）。 */
      const mdShort = (k) => {
        const m = String(k || "").match(/^\d{4}-(\d{2})-(\d{2})$/);
        return m ? `${+m[1]}/${+m[2]}` : "";
      };
      const rangeNote = `本期 ${mdShort(weekKeys[0])} ~ ${mdShort(
        weekKeys[6]
      )} · 上期 ${mdShort(prevWeekKeys[0])} ~ ${mdShort(prevWeekKeys[6])}`;
      const statBlock = (lab, num, unit, ctx, badge) =>
        `<div class="north-caltab-board-delta">
                <div class="north-caltab-board-delta-name">${escapeHtml(lab)}</div>
                <div class="north-caltab-board-delta-v">${num}<span>${escapeHtml(
          unit
        )}</span></div>
                <div class="north-caltab-board-delta-note">${escapeHtml(ctx)}${
          badge || ""
        }</div>
            </div>`;
      /* 环比徽标：上期 > 0 写百分比；上期 = 0 且本期 > 0 写「环比 +N」；
         两期都空返回空串（不挂徽标）。 */
      const deltaBadge = (val, prev, unit) => {
        const d = val - prev;
        if (prev > 0) {
          const pct = Math.round((d / prev) * 100);
          return `<span class="north-caltab-board-delta-badge">环比 ${
            pct > 0 ? "+" : pct < 0 ? "−" : "±"
          }${Math.abs(pct)}%</span>`;
        }
        if (val > 0) {
          return `<span class="north-caltab-board-delta-badge">环比 +${val} ${escapeHtml(
            unit
          )}</span>`;
        }
        return "";
      };
      const deltaBlock = (lab, val, prev, unit) =>
        statBlock(
          lab,
          val,
          unit,
          val > 0 || prev > 0 ? `上周期 ${prev} ${unit}` : "两期都空",
          deltaBadge(val, prev, unit)
        );
      /* 连续块：上下文是日期段；0 天时不说"自哪天"（没有可说的起），
         也不冒充"今天没记"—— 窗口右端不是今天的话那句话是假的。 */
      const streakBlock = (lab, n, ctx) =>
        statBlock(lab, n, "天", ctx || "还没有连续记录", "");
      const deltaHtml = `<div class="north-caltab-board-card north-caltab-board-deltas">
            <div class="north-caltab-board-cardhead"><span class="north-caltab-board-cardtitle">本期概览</span><span class="north-caltab-board-cardsub">近七天 · 连续看全年</span></div>
            <div class="north-caltab-board-deltas-note">${escapeHtml(rangeNote)}</div>
            ${deltaBlock("记录条数", totalCnt, prevTotalCnt, unitShort)}
            ${deltaBlock("记录天数", recordDays, prevRecordDays, "天")}
            ${statBlock("日均记录", avgCnt, unitShort, "七天平均", "")}
            ${statBlock(
              "单日最多",
              peakCnt,
              unitShort,
              peakCnt ? shortDay(peakKey) : "还没有记录",
              ""
            )}
            ${streakBlock("当前连续", curStreak, curStreak ? `自 ${shortDay(curStartKey)}` : "")}
            ${streakBlock(
              "最长连续",
              bestStreak,
              bestStreak
                ? bestStreak > 1
                  ? `${shortDay(bestFromKey)} ~ ${shortDay(bestToKey)}`
                  : shortDay(bestToKey)
                : ""
            )}
            ${statBlock(
              "追踪习惯",
              types.length,
              "个",
              picked && picked.size ? "顶栏筛后" : "全部习惯",
              ""
            )}
            ${statBlock("活跃习惯", trendShown.length, "个", `共 ${types.length} 个`, "")}
            ${statBlock(
              "记录最多",
              topHabit ? habitWeekSum(topHabit) : 0,
              unitShort,
              topHabit && habitWeekSum(topHabit) > 0 ? topHabit.name : "还没有记录",
              ""
            )}
        </div>`;
      /* 两栏并排：左折线、右概览。比例 3:2（原 2:1）—— 右栏是九块 3×3，
         格子要更宽才排得下徽标；左折线仍拿大头。窄屏退成一栏（见 CSS 媒体查询）。 */
      const trendHtml = `<div class="north-caltab-board-heatrow">
            <div class="north-caltab-board-card north-caltab-board-trendcard">
                <div class="north-caltab-board-cardhead"><span class="north-caltab-board-cardtitle">记录趋势</span><span class="north-caltab-board-cardsub">${escapeHtml(
                  weekLabel
                )} · 共 <b>${totalCnt}</b> ${this._calUnit()}</span></div>
                ${
                  trendShown.length
                    ? `<div class="north-caltab-board-trend-legend">${trendLegend}</div>
                <svg class="north-caltab-board-trend" viewBox="0 0 ${TW} ${TH}" role="img" aria-label="最近七天各习惯记录趋势图">
                    <defs>${trendDefs}</defs>
                    ${trendGrid}
                    ${trendCurves}
                    ${trendDots}
                    ${trendXLabels}
                    ${trendHits}
                    ${trendDotHits}
                </svg>`
                    : `<div class="north-caltab-board-empty">${
                        trendSeries.length
                          ? "这七天还没有习惯记录 —— 记上一笔，这里就会出现曲线。"
                          : "还没有挑出习惯 —— 去「习惯」里选几个，这里就会一条曲线一个习惯。"
                      }</div>`
                }
            </div>
            ${deltaHtml}
        </div>`;

      /* —— ③ 习惯打卡：一行一个习惯的点阵 ——
         列 = 最近 30 天，右端跟着锚点走（翻页时整条跟着挪）。
          一年 365 列铺进一屏每个格子就只剩几像素，所以这里固定取最近 30 天；
          想看更长的一段有上面的「记录趋势」（七天）和指标走势（整段）。
          spanDays / boardDayKeys / boardDaysOf 这些取数的家伙式在**上面 ② 里**
          （趋势图也在用同一份），这里不再重复声明。 */
      /* 每 7 天标一个日期（与参考图那种均匀刻度一致）；离末尾不足 3 格的
         那个不画 —— 它居中时会探出去压到右边的「连续」表头，省掉最干净。 */
      const boardHeadLabels = boardDayKeys.map((k, i) => {
        const m = k.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (i % 7 !== 0) return "";
        if (spanDays - 1 - i < 3) return "";
        return `${+m[2]}/${+m[3]}`;
      });
      let lastTick = -1;
      boardHeadLabels.forEach((lab, i) => {
        if (lab) lastTick = i;
      });
      const boardHead = boardHeadLabels
        .map(
          (lab, i) =>
            `<span class="north-caltab-board-dcell-h${
              i === lastTick ? " is-last" : i === 0 ? " is-first" : ""
            }">${lab}</span>`
        )
        .join("");
      const boardRows = types
        .map((t) => {
          const cfg = this._habitConfig(t);
          const color = this._colorOf(t) || DEFAULT_TYPE_COLOR;
          const days = boardDaysOf(t);
          let done = 0;
          const cells = boardDayKeys
            .map((k) => {
              const raw = days[k];
              const v = this._habitDayValue(days, k, cfg);
              /* 「这一天算不算做到」要按习惯自己的周期来：
                 日目标 → 当天值达标；周 / 月目标 → 成功单元是整周 / 整月，
                 单看一天没有意义，那天**打了卡**就算做到（口径与年热力
                 把「有记录」记为等级 1 一致）。 */
              const ok =
                cfg.period === "day"
                  ? this._habitPeriodAchieved(cfg, v)
                  : !!raw;
              const off = this._habitOffState(cfg, k);
              if (raw && ok) done += 1;
              const cls = ["north-caltab-board-dcell"];
              if (raw) cls.push("is-record");
              if (raw && ok) cls.push("is-done");
              if (off) cls.push("is-off");
              if (k > todayKey) cls.push("is-future");
              const tip = off
                ? `${k} · ${off < 0 ? "未开始" : "已结束"}`
                : raw
                  ? `${k} · ${this._fmtStatsDur(raw.min)} · ${raw.cnt} ${this._calUnit()}${
                      cfg.period === "day"
                        ? ` · ${ok ? "达标" : "未达标"}`
                        : ` · 本期累计中`
                    }`
                  : `${k} · 未记录`;
              return `<div class="${cls.join(" ")}" style="--tt-c:${escapeHtml(
                color
              )}" data-tip="${escapeHtml(tip)}"></div>`;
            })
            .join("");
          const rate = Math.round((done / spanDays) * 100);
          const streak = this._habitStreak(days, toDate.getFullYear(), cfg);
          return `<div class="north-caltab-board-habit">
                <span class="north-caltab-board-habit-name" style="--tt-c:${escapeHtml(
                  color
                )}"><i></i>${escapeHtml(cfg.alias || t)}</span>
                <div class="north-caltab-board-dgrid">${cells}</div>
                <span class="north-caltab-board-habit-streak">${sicon(
                  "iconPlugZap"
                )}${streak.n}</span>
                <span class="north-caltab-board-habit-rate">${rate}%</span>
            </div>`;
        })
        .join("");
      const boardRate = types.length
        ? Math.round(
            types.reduce((s, t) => {
              const cfg = this._habitConfig(t);
              const days = boardDaysOf(t);
              let done = 0;
              boardDayKeys.forEach((k) => {
                if (!days[k]) return;
                if (cfg.period === "day") {
                  if (
                    this._habitPeriodAchieved(
                      cfg,
                      this._habitDayValue(days, k, cfg)
                    )
                  )
                    done += 1;
                } else done += 1;
              });
              return s + (done / spanDays) * 100;
            }, 0) / types.length
          )
        : 0;
      const habitHtml = `<div class="north-caltab-board-card north-caltab-board-habits">
            <div class="north-caltab-board-cardhead"><span class="north-caltab-board-cardtitle">习惯打卡</span><span class="north-caltab-board-cardsub">近 ${spanDays} 天 · 完成 <b>${boardRate}%</b></span></div>
            ${
              types.length
                ? `<div class="north-caltab-board-dhead"><span class="north-caltab-board-habit-name is-head"></span><div class="north-caltab-board-dgrid">${boardHead}</div><span class="north-caltab-board-habit-streak is-head">连续</span><span class="north-caltab-board-habit-rate is-head">完成率</span></div>${boardRows}`
                : `<div class="north-caltab-board-empty">${
                    picked && picked.size
                      ? "当前筛选里没有习惯 —— 习惯是按「设置 → 习惯设置」里挑的那几个类型算的。"
                      : "还没有设置习惯，去「设置 → 习惯设置」里挑几个类型。"
                  }</div>`
            }
            <div class="north-caltab-board-dlegend"><span><i class="north-caltab-board-dcell is-done" style="--tt-c:var(--b3-theme-primary)"></i>达标</span><span><i class="north-caltab-board-dcell is-record"></i>未达标</span><span><i class="north-caltab-board-dcell"></i>没有记录</span></div>
        </div>`;

      /* —— ③′ 类型分布：这一段里各类型各占多少（占比条 + 条数 + 占比） ——
         条数直接数记录（与上面热力图那张卡的合计是同一份数据、同一个数）；
         用时走统计视图那套口径（_statsTypeDurations），只放悬停气泡里 ——
         行上留条数与占比就够读了。顶栏筛了类型就只剩筛中的那些，
         所以「看哪个类型更重」和「只看某一个」两件事在同一屏里连得起来。 */
      /* 这一段里的记录（跟顶栏类型筛选走）。下面两张「类型」卡各看各的一段 ——
         默认都是工作台那段滚动的一年，卡上切了周期才各看各的；
         所以这里只备好「按一段取记录」的小工具，不再预先算一份窗口内的数。 */
      const recsIn = (from, to) =>
        records.filter((r) => r && r.date && r.date >= from && r.date <= to);

      /* 「各类型条数」这张卡（早先叫「类型分布」）**已按要求移除** ——
         它与「类型」分类里那张环形的「类型分布」是**同一份数据**：
         环形已经同时给了占比与条数，横条这张只是把同一个数换个方向再排一遍。
         想恢复的话：它是从 recsIn(from, to) 数条数 + _statsTypeDurations 取用时
         现算出来的，_boardCardHead("type", "各类型条数", …) 那套卡头控件也还在，
         在 BOARD_TABS 里给某个分类加回 "typeCount"、并在块表里接上即可。 */

      /* —— ③″ 类型时间轴：**一天**的 24 小时按类型分段上色 ——
         参考图那块「每日时间轴」的读法：横向铺开 00:00 → 24:00，
         每种类型一段色块，上面一行图例、下面两小时一格刻度。

         它天生是单日的图，所以这里给它一个**自己的日期**：
           ① 点热力图上某一格 → 就钉在那一天（卡头出现「回到今天」）；
           ② 卡头切到「周 / 月」→ 那就把这几天 / 这一个月的记录**叠**成一张图
              （同类型同小时段的色块合并，读的是「这段日子几点在做什么」）；
           ③ 都没指定 → 跟工作台窗口的右端（默认就是今天）走。
         三档共用下面同一份摆段逻辑，只有「看哪几天」不一样。 */
      const tlPeriod = this._calTabBoardTlPeriod || "day";
      const tlAnchor =
        this._calTabBoardTlAnchor instanceof Date
          ? this._calTabBoardTlAnchor
          : this._calTabBoardDay
            ? new Date(`${this._calTabBoardDay}T00:00:00`)
            : null;
      const tlWin = this._boardCardWindow(tlPeriod, tlAnchor);
      /* 「日」这一档就是一天；「周 / 月」把区间里那几天合成一张图，
         所以下面的 dayKeys 是**要摆的日期清单**，不再只有一个 key。 */
      const tlDayKeys = [];
      {
        const s = new Date(`${tlWin.from}T00:00:00`);
        const e = new Date(`${tlWin.to}T00:00:00`);
        const n = Math.round((e - s) / 86400000) + 1;
        /* 月视图最多 31 天，一天一天铺得下；再长（理论上到不了）就截住，
           免得一次渲染几千个块把这一屏卡死 */
        for (let i = 0; i < Math.min(n, 31); i++) {
          const d = new Date(s.getTime() + i * 86400000);
          tlDayKeys.push(this._calKey(d));
        }
      }
      const tlDays = tlDayKeys.map((k) => new Date(`${k}T00:00:00`));
      /* 一天一行：日视图只有一行（大横条），周 / 月是多行（每行一条细横条）。
         多行时不铺图例（色点已经贴在每一段上），单行时铺 —— 参考图那样。 */
      const tlMulti = tlDays.length > 1;
      /* 每 2 小时一条刻度（与参考图一致）；窄屏由样式表隔一条藏一条 */
      const tlTicks = [];
      for (let h = 0; h <= 24; h += 2) {
        tlTicks.push(
          `<span class="north-caltab-board-tltick${
            h % 4 === 0 ? " is-wide" : ""
          }" style="left:${((h / 24) * 100).toFixed(3)}%">${pad2(h)}:00</span>`
        );
      }
      const tlLines = [];
      for (let h = 2; h < 24; h += 2) {
        tlLines.push(
          `<i style="left:${((h / 24) * 100).toFixed(3)}%"></i>`
        );
      }
      /* 图例按出现的先后排（哪种类型先出现就先列） */
      const tlSeen = new Map();
      let tlTotalMin = 0;
      const tlRowHtml = tlDays
        .map((d) => {
          const k = this._calKey(d);
          const rows = this._calDayRows(
            records.filter((r) => r && r.date === k)
          ).filter((x) => x.range);
          let segs = "";
          rows.forEach((x) => {
            const t = ((x.record && x.record.type) || "").trim();
            const color = t ? this._colorOf(t) : DEFAULT_TYPE_COLOR;
            const name = t || "未归类";
            if (!tlSeen.has(name)) tlSeen.set(name, color);
            /* 算得出区间（有上一条 / 手写了起止）就按区间铺；
               当天只有一条、又没有起止时算不出跨度 —— 这种只留一枚「时间点」
               标记，否则只有一条记录的日记会看到一条空荡荡的时间轴，
               像是插件没读到数据。 */
            const solid = x.hasRange && x.end > x.start;
            if (solid) tlTotalMin += x.dur;
            const left = ((solid ? x.start : x.range.start) / 1440) * 100;
            const width = solid ? ((x.end - x.start) / 1440) * 100 : 0.4;
            segs += `<i class="north-caltab-board-tlseg${
              solid ? "" : " is-point"
            }" style="left:${left.toFixed(3)}%;width:${Math.max(
              solid ? 0.12 : 0,
              width
            ).toFixed(3)}%;background:${escapeHtml(color)}" data-tip="${escapeHtml(
              solid
                ? `${k} ${this._fmtMin(x.start)} ~ ${this._fmtMin(
                    x.end
                  )} · ${name} · ${this._fmtDurShort(x.dur)}`
                : `${k} ${this._fmtMin(x.range.start)} · ${name} · 只记了时间点，不计时长`
            )}"></i>`;
          });
          const track = `<div class="north-caltab-board-tltrack${
            tlMulti ? " is-thin" : ""
          }"><div class="north-caltab-board-tllines">${tlLines.join(
            ""
          )}</div>${segs}</div>`;
          if (!tlMulti) return track;
          /* 还没到的日子整行压淡：周 / 月这两档会铺到周期末尾，
             未来那几天本来就没有记录，压淡才不会让人误以为「数据丢了」 */
          const future = k > todayKey;
          return `<div class="north-caltab-board-tlrow${
            future ? " is-future" : ""
          }"><span class="north-caltab-board-tlrowlab">${
            d.getMonth() + 1
          }/${d.getDate()}</span>${track}</div>`;
        })
        .join("");
      const tlLegend = Array.from(tlSeen.keys())
        .map(
          (name) =>
            `<span class="north-caltab-board-tllegitem" style="--tt-c:${escapeHtml(
              tlSeen.get(name)
            )}"><i></i>${escapeHtml(name)}</span>`
        )
        .join("");
      const timelineHtml = `<div class="north-caltab-board-card north-caltab-board-timeline">
            ${this._boardCardHead(
              "tl",
              "类型时间轴",
              tlWin.period,
              tlWin.label,
              tlTotalMin ? `合计 <b>${this._fmtDurShort(tlTotalMin)}</b>` : "",
              {
                /* 单日才给「今天」—— 周 / 月两档是整段的读法，跳回某一天没有意义 */
                pills: ["day", "week", "month"],
                extra:
                  tlWin.period === "day"
                    ? `<button class="north-caltab-board-todaymini" type="button" data-bcard-today="tl" data-tip="看今天">今</button>`
                    : "",
              }
            )}
            ${
              tlSeen.size
                ? `<div class="north-caltab-board-tllegend">${tlLegend}</div>
                   <div class="north-caltab-board-tlrows">${tlRowHtml}</div>
                   <div class="north-caltab-board-tlaxis${
                     tlMulti ? " is-indent" : ""
                   }">${tlTicks.join("")}</div>`
                : `<div class="north-caltab-board-empty">这一段还没有带时间的记录。</div>`
            }
        </div>`;

      /* —— ③‴ 类型时长汇总：这一段里各类型累计多久，一行一条横杆 ——
         横杆按当期最长的那条归一，条右端直接写时长（`4h31m`），
         下方一条 0h 起的刻度带 —— 与参考图那张「各大类时长汇总」同款读法。
         空杆（0 分钟）不占行：只记录的类型本来就不参与时长口径。
         周期由卡头那颗 pill 决定，默认跟着工作台那段滚动的一年。 */
      const durPeriod = this._calTabBoardDurPeriod || "board";
      const durWin = this._boardCardWindow(
        durPeriod,
        this._calTabBoardDurAnchor
      );
      const durMinutes = this._statsTypeDurations(
        recsIn(durWin.from, durWin.to)
      ).minutes;
      const durRows = Array.from(durMinutes.keys())
        .map((name) => ({
          name,
          min: durMinutes.get(name) || 0,
          color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
        }))
        .filter((t) => t.min > 0)
        .sort((a, b) => b.min - a.min);
      const durTotalMin = durRows.reduce((s, t) => s + t.min, 0);
      /* 刻度上限取「好看的整数小时」：先按最长那条定出大致的量级，
         再从这串步长里挑一个能让刻度不超过 5 条的 */
      const durMaxH = Math.max(1, Math.ceil((durRows[0] ? durRows[0].min : 0) / 60));
      const durStepList = [1, 2, 3, 4, 6, 8, 12, 24, 48, 72, 168, 336, 720, 1440];
      const durStep = durStepList.find((s) => durMaxH / s <= 5) || 1440;
      let durAxisMax = Math.max(durStep, Math.ceil(durMaxH / durStep) * durStep);
      /* 时长写在条的**外面**（右端外侧），所以最长那条得留出写字的空档：
         顶到 88% 以上就再放大一档刻度。宁可右边空一格，也别让数字探出卡片。 */
      const durPeak = durRows.length ? durRows[0].min : 0;
      if (durPeak / (durAxisMax * 60) > 0.88) durAxisMax += durStep;
      const durSpan = durAxisMax * 60;
      /* 刻度位置：从 0 到轴顶等间隔一档，底部那排刻度按它定位。
         （曾经还铺过一层同样位置的**竖网格线**，后来去掉了 ——
         有底下一排刻度就够读尺度，竖线只会让整块看着像表格。） */
      const durTicks = [];
      for (let h = 0; h <= durAxisMax; h += durStep) {
        durTicks.push({ h, pct: (h / durAxisMax) * 100 });
      }
      /* 刻度单位：轴不长时一律用小时；轴长到两天以上、且这一格正好整天时才换「天」。
         注意**不能**简单地写 `h < 24 ? 小时 : 天` —— 加到 30h 的轴会印出「1.25天」
         这种读不通的刻度。0 那一格永远写 0h（否则会变成「0天」）。 */
      const durTickText = (h) => {
        if (h === 0) return "0h";
        if (h % 24 === 0 && durAxisMax >= 48) return `${h / 24}天`;
        return `${h}h`;
      };
      const durAxisLabels = durTicks
        .map(
          (t) =>
            `<span class="north-caltab-board-duraxis-lab" style="left:${t.pct.toFixed(
              3
            )}%">${durTickText(t.h)}</span>`
        )
        .join("");
      /* 名字列宽按当期最长的类型名算（中文按全宽、拉丁按 0.55 估）——
         所有行共用同一个宽度，条形才都从同一条竖线上起步。
         这个值同时喂给 CSS 的 --dur-namew，竖网格线 / 坐标轴的左侧空档
         都由它推出来，三处永远对齐。 */
      const durNameUnits = Math.max(
        1,
        ...durRows.map((t) =>
          [...t.name].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 1 : 0.55), 0)
        )
      );
      const durNameW = Math.ceil(durNameUnits * 12.5) + 2;
      /* 一行 = 名字 + 条形区。条形区里条自左端起画，时长贴在条尾外侧。
         行上**不带任何底色**（连行号 / 类型色都不需要）：这一块的主角是条，
         行只是它的容器 —— 加底色会把整块切成一格一格的表格。
         整块最后只剩「名字 + 条 + 数值 + 底下一排刻度」，别的都别加。 */
      const durBarRows = durRows
        .map((t) => {
          const pct = Math.min(100, (t.min / durSpan) * 100);
          /* 兜底：万一某条还是顶到了右端（刻度放大也追不上时），把时长挪进条里 */
          const inside = pct > 92;
          return `<div class="north-caltab-board-durrow" data-tip="${escapeHtml(
            `${t.name} · 累计 ${this._fmtStatsDur(t.min)}`
          )}">
                <span class="north-caltab-board-durname">${escapeHtml(t.name)}</span>
                <div class="north-caltab-board-durplot">
                    <i class="north-caltab-board-durbar" style="width:${pct.toFixed(
                      2
                    )}%;background:${escapeHtml(t.color)}"></i>
                    <span class="north-caltab-board-durval${
                      inside ? " is-inside" : ""
                    }" style="left:${pct.toFixed(2)}%">${this._fmtDurShort(t.min)}</span>
                </div>
            </div>`;
        })
        .join("");
      const durationHtml = `<div class="north-caltab-board-card north-caltab-board-durs">
            ${this._boardCardHead(
              "dur",
              "类型时长汇总",
              durWin.period,
              durWin.label,
              durTotalMin ? `合计 <b>${this._fmtDurShort(durTotalMin)}</b>` : ""
            )}
            ${
              durRows.length
                ? `<div class="north-caltab-board-durchart" style="--dur-namew:${durNameW}px">
                    <div class="north-caltab-board-durrows">${durBarRows}</div>
                    <div class="north-caltab-board-duraxis"><span class="north-caltab-board-duraxis-gap"></span><div class="north-caltab-board-duraxis-track">${durAxisLabels}</div></div>
                   </div>`
                : `<div class="north-caltab-board-empty">这段区间里还没有能算出时长的记录。</div>`
            }
        </div>`;

      /* —— ④ 指标走势：挑中的指标各一张小折线（复用指标视图那套成图） —— */
      /* 指标固定读「记录」那份数据（不看日历数据源设置），顶栏类型筛选照常管用 ——
         与指标视图同一套口径，这样两处的曲线对得上。 */
      const metrics = this._metrics();
      /* 与指标视图同一套：类型筛选 + 「只看任务」都是与关系 */
      const boardTaskOnly =
        !!this._calTabTaskOnly && this._taskTypes().length > 0;
      const metricRecords = this._metricRecords().filter((r) => {
        if (!r) return false;
        if (boardTaskOnly && !this._isTaskRecord(r)) return false;
        if (picked && picked.size && !picked.has(String(r.type || "").trim()))
          return false;
        return true;
      });
      const metricWindow = win;
      this._boardChartCache = new Map();
      let boardMetricHtml;
      if (!metrics.length) {
        boardMetricHtml = `<div class="north-caltab-board-empty">还没有指标。去「设置 → 指标设置」里建一个，这里就会长出一条曲线。</div>`;
      } else {
        let seq = 0;
        boardMetricHtml = metrics
          .slice(0, 6)
          .map((x) => {
            const metric = x.metric;
            const series = this._metricSeries(metricRecords, metric, metricWindow);
            const points = series.lines.reduce(
              (n, l) => n + l.points.length,
              0
            );
            let lastPoint = null;
            series.lines.forEach((l) => {
              const p = l.points[l.points.length - 1];
              if (p && (!lastPoint || p.key > lastPoint.key)) lastPoint = p;
            });
            const cacheKey = `b${seq++}`;
            if (points) this._boardChartCache.set(cacheKey, { metric, series });
            return `<div class="north-caltab-board-metric">
                <div class="north-caltab-board-metric-head">
                    <span class="north-caltab-board-metric-dot" style="background:${escapeHtml(
                      metric.color
                    )}"></span>
                    <span class="north-caltab-board-metric-name">${escapeHtml(
                      metric.name
                    )}</span>
                    <span class="north-caltab-board-metric-last">${
                      lastPoint
                        ? `${Number(lastPoint.value).toFixed(metric.decimals)}${
                            metric.unit ? " " + escapeHtml(metric.unit) : ""
                          }`
                        : "暂无数据"
                    }</span>
                </div>
                ${
                  points
                    ? `<div class="north-caltab-board-chartbox" data-caltab-board-chart="${cacheKey}"></div>`
                    : `<div class="north-caltab-board-metric-none">这段区间里没找到数值</div>`
                }
            </div>`;
          })
          .join("");
      }
      const metricHtml = `<div class="north-caltab-board-card north-caltab-board-metrics">
            <div class="north-caltab-board-cardhead"><span class="north-caltab-board-cardtitle">指标走势</span><span class="north-caltab-board-cardsub">${
              metrics.length
                ? this._metricRangeLabel(metricWindow.from, metricWindow.to)
                : ""
            }</span></div>
            <div class="north-caltab-board-metricgrid">${boardMetricHtml}</div>
        </div>`;

      /* 页内分类栏：照 pinch 的 .stats-tabs 那套（胶囊 + 选中反色）。
         用的是**普通按钮 + role=tab**，不是思源顶栏那组段位 —— 它管的是
         "这一屏铺哪几张卡"，与顶栏"看哪个视图"是两件事，别混。
         横向溢出时可滚（分类以后变多也不会挤爆），滚动条藏起来。 */
      const tabsHtml = `<nav class="north-caltab-board-tabs" role="tablist" aria-label="工作台分类">${BOARD_TABS.map(
        (t) =>
          `<button type="button" role="tab" aria-selected="${
            t.value === tab
          }" class="${t.value === tab ? "active" : ""}" data-board-tab="${t.value}">${t.label}</button>`
      ).join("")}</nav>`;

      /* 块代号 → 算好的 HTML。**每个块在这里只有一处出口**，
         所以不存在"定义了却忘了铺出去"这种静默消失（上一个版本就栽在这上面）。
         键必须与 BOARD_TABS 里写的完全一致 —— 有单测逐个核对。 */
      /* 键必须与 BOARD_TABS 里的代号**一一对应且全表唯一** ——
         这里是对象字面量：写重了不会报错，后一个会把前一个悄悄吃掉。
         （习惯那张「趋势 + 环比」= trendDelta；记录那张「每日走势」= trendLine。） */
      const blockHtml = {
        reviewCard: this._buildReviewHtml(),
        reviewFoot: this._buildReviewFootprintHtml(),
        taskStats: this._buildTaskStatsHtml(win, rangeLabel),
        taskRhythm: this._buildTaskRhythmHtml(win, rangeLabel),
        trendDelta: trendHtml,
        habitGrid: habitHtml,
        cards: stats.cards,
        recHeat: stats.heatSection,
        daily: stats.dailySection,
        dist: stats.distSection,
        detail: stats.detailSection,
        trendLine: stats.trendSection,
        typeDist: stats.typeSection,
        timeline: timelineHtml,
        duration: durationHtml,
        metric: metricHtml,
      };
      /* 铺的顺序**取自 BOARD_TABS 里该分类的 blocks**，不在这里写死 ——
         以后调顺序 / 增删块只改常量一处，不会出现"表里改了、渲染没跟上"。
         唯一的例外是「习惯」那两张：套一层 .north-caltab-board-grid
         （与原来一样整行铺开、上下两张）。 */
      let boardBody = tabBlocks.map((k) => blockHtml[k] || "").join("");
      if (tab === "habit") {
        boardBody = `<div class="north-caltab-board-grid">${boardBody}</div>`;
      }

      /* 今日进度放在胶囊**上面**：它是这一屏的常驻页头（说"今天"），
         切分类时它不动，动的是它下面那一组卡。 */
      return `<div class="north-caltab-board">
            ${progressHtml}
            ${tabsHtml}
            ${boardBody}
        </div>`;
    }

    /* 工作台里的折线按每张小卡的真实宽度成图（与指标视图 _fitMetricCharts 同理：
       SVG 字号跟着 viewBox 缩放，宽度写死就会一会儿太小一会儿太大）。 */
    _fitBoardCharts(container) {
      if (!container || !this._boardChartCache) return;
      const boxes = container.querySelectorAll("[data-caltab-board-chart]");
      boxes.forEach((box) => {
        const hit = this._boardChartCache.get(
          box.getAttribute("data-caltab-board-chart") || ""
        );
        if (!hit) return;
        const draw = () => {
          const w = Math.round(box.clientWidth || 0);
          const width = w > 0 ? w : 460;
          if (box._boardW === width && box.firstChild) return;
          box._boardW = width;
          box.innerHTML = this._metricChartSvg(hit.series, hit.metric, width);
        };
        draw();
        if (typeof ResizeObserver === "function" && box._boardRO !== true) {
          box._boardRO = true;
          const ro = new ResizeObserver(() => {
            if (!box.isConnected) {
              ro.disconnect();
              return;
            }
            draw();
          });
          ro.observe(box);
        }
      });
    }

    /* ===================== 任务统计（工作台「任务」分类） =====================
       只看「被标成任务的那些类型」的记录。两条刻意的边界：
         · 数据源是「创建的文档」时整块不出现 —— 文档没有完成状态，
           硬凑一个完成率只会是假的；
         · 没配任务类型时给一张引导卡，而不是空着（空着像坏了）。
       ─────────────────────────────────────────────────────────── */

    /* 这一段里被标成任务的记录（已按当前类型筛选 / 只看任务过一遍）。
       与其它卡片同一口径：走 _calTabFilteredRecords()，
       所以顶栏筛了「阅读」、这里就只数阅读里的任务。 */
    _taskBoardRecords(win) {
      if (this._calSource() === "docs") return [];
      const all = this._calTabFilteredRecords() || [];
      if (!this._taskTypes().length) return [];
      /* win.from / win.to 是 YYYY-MM-DD 键，而 _filterLifeLogDockByRange
         收的是 Date —— 这里转一次，别把字符串直接塞进去。 */
      const inWin = this._filterLifeLogDockByRange(
        all,
        new Date(`${win.from}T00:00:00`),
        new Date(`${win.to}T00:00:00`)
      );
      return inWin.filter((r) => this._isTaskRecord(r));
    }

    /* 任务统计卡：一行「大数」+ 一条完成进度 + 几块明细。
       为什么把完成率做成主角：任务页最想知道的就是"该做的做完了没"，
       条数只是过程量。明细里那几块各自回答一个具体问题
       （还剩多少 / 每天多少 / 哪几天在动 / 哪类最重）。 */
    _buildTaskStatsHtml(win, rangeLabel) {
      const records = this._taskBoardRecords(win);
      if (!this._taskTypes().length) {
        return `<div class="north-caltab-board-card north-caltab-task">
            <div class="north-caltab-board-cardhead">
                <span class="north-caltab-board-cardtitle">任务统计</span>
                <span class="north-caltab-board-cardsub">${escapeHtml(rangeLabel)}</span>
            </div>
            <div class="north-caltab-board-empty">还没有把任何类型当成任务。去「设置 → 任务设置」把常做的事标成任务，这一页就会开始统计完成情况。<br><button class="north-caltab-habit-empty-btn" type="button" data-caltab-act="settings" data-settings-group="task">去设置</button></div>
        </div>`;
      }
      const total = records.length;
      const done = records.filter((r) => r && r.done).length;
      const left = total - done;
      const pct = total ? Math.round((done / total) * 100) : 0;
      /* 有记录的天数 / 平均每天多少条：分母用「这一段的天数」而不是"有记录的天数"，
         否则"日均"会永远等于"有记录那天的平均"，看不出懈怠的日子。 */
      const dayKeys = new Set();
      records.forEach((r) => {
        if (r && r.date) dayKeys.add(r.date);
      });
      const days = Math.max(1, Number(win.days) || this._boardWindow().days);
      const perDay = total ? Math.round((total / days) * 10) / 10 : 0;
      /* 类型分布：只列任务类型里真的出现过的，按条数排 ——
         这一页问的是"哪些事占得多"，条数比时长更直观（任务常常不记时长）。 */
      const byType = new Map();
      records.forEach((r) => {
        const name = String((r && r.type) || "").trim();
        if (!name) return;
        const cur = byType.get(name) || { cnt: 0, done: 0 };
        cur.cnt += 1;
        if (r.done) cur.done += 1;
        byType.set(name, cur);
      });
      const typeRows = Array.from(byType.entries())
        .map(([name, v]) => ({
          name,
          cnt: v.cnt,
          done: v.done,
          color: this._colorOf(name) || DEFAULT_TYPE_COLOR,
        }))
        .sort((a, b) => b.cnt - a.cnt);
      const maxCnt = typeRows.reduce((m, t) => Math.max(m, t.cnt), 0) || 1;
      const typeHtml = typeRows
        .map(
          (t) => `<div class="north-caltab-task-type" style="--tt-c:${escapeHtml(
            t.color
          )}">
                <span class="north-caltab-task-typename"><i></i>${escapeHtml(
                  t.name
                )}</span>
                <span class="north-caltab-task-typetrack"><i style="width:${Math.max(
                  3,
                  Math.round((t.cnt / maxCnt) * 100)
                )}%"></i></span>
                <span class="north-caltab-task-typenum">${t.done}/${t.cnt}</span>
            </div>`
        )
        .join("");
      const cell = (num, unit, label) =>
        `<div class="north-caltab-task-cell"><b>${num}<i>${unit}</i></b><span>${label}</span></div>`;
      return `<div class="north-caltab-board-card north-caltab-task">
            <div class="north-caltab-board-cardhead">
                <span class="north-caltab-board-cardtitle">任务统计</span>
                <span class="north-caltab-board-cardsub">${escapeHtml(
                  rangeLabel
                )} · 共 ${total} 条</span>
            </div>
            <div class="north-caltab-task-hero">
                <div class="north-caltab-task-rate">
                    <b>${pct}<i>%</i></b>
                    <span>完成率</span>
                </div>
                <div class="north-caltab-task-bar">
                    <div class="north-caltab-task-track"><i style="width:${pct}%"></i></div>
                    <div class="north-caltab-task-barnote">已完成 <b>${done}</b> · 待完成 <b>${left}</b></div>
                </div>
            </div>
            <div class="north-caltab-task-cells">
                ${cell(total, "条", "任务总数")}
                ${cell(dayKeys.size, "天", "有任务的天")}
                ${cell(perDay, "", "日均条数")}
            </div>
            ${
              typeHtml
                ? `<div class="north-caltab-task-types">${typeHtml}</div>`
                : `<div class="north-caltab-board-empty">这一段还没有任务记录。</div>`
            }
        </div>`;
    }

    /* 任务节奏卡：按天（或按周 / 月）画「新增 vs 完成」两组柱。
       为什么值得单开一张：上面那张只说"总体完成率"，
       看不出"是不是堆在最后一天突击"。两组柱并排，堆没堆一眼就看出来。
       粒度跟着工作台那段窗口走：一年 → 按月，一个月 → 按天，
       一周 → 按天。桶太多会挤成一片，所以超过 40 个桶就自动降一档。 */
    _buildTaskRhythmHtml(win, rangeLabel) {
      const records = this._taskBoardRecords(win);
      if (!this._taskTypes().length || !records.length) return "";
      const days = Math.max(1, Number(win.days) || 1);
      const scale = days > 120 ? "month" : days > 45 ? "week" : "day";
      const buckets = new Map();
      const keyOf = (dateKey) => this._metricBucketKey(dateKey, scale);
      /* 先把这一段的桶全部建出来（含 0），否则稀疏的日子会被跳过、
         柱子之间就"没有间隔"了，看着像连续几天都有记录。 */
      const from = new Date(`${win.from}T00:00:00`);
      for (let i = 0; i < days; i++) {
        const d = new Date(from.getTime() + i * 86400000);
        const k = keyOf(this._calKey(d));
        if (k && !buckets.has(k)) buckets.set(k, { add: 0, done: 0 });
      }
      records.forEach((r) => {
        const k = keyOf(r.date);
        const b = k && buckets.get(k);
        if (!b) return;
        b.add += 1;
        if (r.done) b.done += 1;
      });
      const list = Array.from(buckets.entries()).map(([key, v]) => ({
        key,
        ...v,
      }));
      const maxV = list.reduce((m, b) => Math.max(m, b.add, b.done), 0) || 1;
      const label = (key) => {
        if (scale === "month") {
          const m = String(key).match(/^\d{4}-(\d{2})$/);
          return m ? `${+m[1]}月` : "";
        }
        const m = String(key).match(/^\d{4}-\d{2}-(\d{2})$/);
        return m ? `${+m[1]}` : "";
      };
      /* 标签隔几个写一个：一天一根时全写会糊成一条黑线 */
      const step = list.length > 24 ? Math.ceil(list.length / 12) : 1;
      const bars = list
        .map((b, i) => {
          const hAdd = Math.max(b.add ? 4 : 0, Math.round((b.add / maxV) * 100));
          const hDone = Math.max(b.done ? 4 : 0, Math.round((b.done / maxV) * 100));
          return `<div class="north-caltab-task-rcol" data-tip="${escapeHtml(
            `${b.key} · 新增 ${b.add} · 完成 ${b.done}`
          )}">
                <div class="north-caltab-task-rbars"><i class="is-add" style="height:${hAdd}%"></i><i class="is-done" style="height:${hDone}%"></i></div>
                <span class="north-caltab-task-rlabel">${
                  i % step === 0 ? label(b.key) : ""
                }</span>
            </div>`;
        })
        .join("");
      return `<div class="north-caltab-board-card north-caltab-task-rhythm">
            <div class="north-caltab-board-cardhead">
                <span class="north-caltab-board-cardtitle">任务节奏</span>
                <span class="north-caltab-board-cardsub">${escapeHtml(
                  rangeLabel
                )} · <span class="north-caltab-task-leg is-add"><i></i>新增</span><span class="north-caltab-task-leg is-done"><i></i>完成</span></span>
            </div>
            <div class="north-caltab-task-rchart">${bars}</div>
        </div>`;
    }

    /* 习惯视图主体：顶部「今日完成 x / y」+ 进度条，然后一个习惯一张卡，
       最后一条**共用**的等级说明（几个习惯都是「合计时长」分级，说明一条就够）。
       视图自己带一组周期段位（日 / 周 / 月 / 年 / 范围）：年是原来的整年热力，
       其余周期把每张卡的格子区换成对应窗口的展示（月历格 / 周条 / 单日 / 流式格）。 */
    _buildCalendarHabitHtml(year) {
      /* 「只看任务」开着时，只留本身就是任务类型的习惯：
         这一屏追踪的是"我挑的那几个类型"，任务开关问的是"其中哪些是任务"，
         两个条件是与关系（与日历 / 工作台那边同一口径）。
         名单走 _habitShownTypes，关系图用的是同一份。 */
      const allHabits = this._habitTypes();
      const types = this._habitShownTypes();
      const taskOnly =
        !!this._calTabTaskOnly && this._taskTypes().length > 0;
      /* 习惯一个都没配 vs. 配了但被任务筛选清空：两种空态说法不一样，
         后者要是也说"去设置里挑几个类型"，用户会以为自己配置丢了。 */
      const emptyByTask = taskOnly && allHabits.length > 0 && !types.length;
      const todayKey = this._calKey(new Date());
      const now = new Date();
      /* 周期与锚点：_paintCalendarTab 已保证初始化，这里只兜底 */
      const period = this._calTabHabitPeriod || "year";
      const anchor =
        this._calTabHabitAnchor instanceof Date ? this._calTabHabitAnchor : new Date();
      const rangeWin = period === "range" ? this._habitRangeWindow() : null;
      const sicon = (id) =>
        `<svg class="north-caltab-habit-sicon" viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><use xlink:href="#${id}"></use></svg>`;

      /* 习惯头像：类型色淡底圆 + 名字首字（周列表 / 月卡头部共用） */
      const avatar = (color, label) =>
        `<span class="north-caltab-habit-avatar" style="--tt-c:${escapeHtml(
          color
        )}">${escapeHtml((label || "?").slice(0, 1))}</span>`;
      /* 时间范围状态徽标：「今天」落在范围外就直说（未开始 / 已结束），
         让「今日完成 x/y」里那枚没打勾的卡有处可查；没设范围不占位。 */
      const rangeBadge = (cfg) => {
        if (!cfg.start && !cfg.end) return "";
        if (cfg.start && todayKey < cfg.start)
          return `<span class="north-caltab-habit-rbadge">未开始</span>`;
        if (cfg.end && todayKey > cfg.end)
          return `<span class="north-caltab-habit-rbadge">已结束</span>`;
        return "";
      };
      /* 打卡点阵共用的单格内容与气泡：实心格里直接显示当天的记录条数
         （1 条也显示 1，多条显示 2、3…），其余信息（时长 / 达标情况）
         交给悬停气泡 —— 格子上只留一眼能读的。
         传了 cfg（目标模型）就顺带认「时间范围」：范围外的日子压淡，
         气泡直说「未开始 / 已结束」，不冒充「未记录」。 */
      const dotCell = (dt, raw, cls, key, cfg) => {
        const isFuture = dt > now;
        const all = cls.slice();
        if (raw && raw.cnt > 1) all.push("is-count");
        else if (raw) all.push("is-done");
        if (isFuture) all.push("is-future");
        if (key === todayKey) all.push("is-today");
        let tip = raw
          ? `${key} · ${this._fmtStatsDur(raw.min)} · ${raw.cnt} ${this._calUnit()}`
          : `${key} · 未记录`;
        const off = cfg ? this._habitOffState(cfg, key) : 0;
        if (off) {
          all.push("is-off");
          tip = `${key} · ${off < 0 ? "未开始" : "已结束"}`;
        }
        const inner = raw ? `${raw.cnt}` : "";
        return `<div class="${all.join(
          " "
        )}" data-caltab-habitday="${key}" data-tip="${escapeHtml(tip)}">${inner}</div>`;
      };

      /* 周期段位行：与顶栏视图切换同一套段位样式（.north-caltab-segments）。
         选「范围」时在右边补两个日期输入，改动即重绘（change 委托在容器上）。
         —— 这里**才是**决定看哪种形态的开关（日卡 / 周条 / 月历 / 年热力 / 范围流式格）。
         习惯卡上那枚「查看窗口」只管范围模式下自己那一段，不抢这个开关的活。
         （别在这行加 data-tip：提示气泡会压在段位上，把「周」这些按钮挡掉。） */
      const perBtn = (key, txt) =>
        `<button class="${period === key ? "active" : ""}" data-caltab-habitper="${key}">${txt}</button>`;
      let toolbarHtml = `<div class="north-caltab-habit-toolbar"><div class="north-caltab-segments north-caltab-habit-periods">${perBtn(
        "day",
        "日"
      )}${perBtn("week", "周")}${perBtn("month", "月")}${perBtn(
        "year",
        "年"
      )}${perBtn("range", "范围")}</div>`;
      /* 起止日期：两枚胶囊按钮 + 自绘日历弹层（替换原生 date 输入，
         观感与插件其它浮层一致）。弹层一次只开一个字段，
         浏览月份存在实例上（_calTabHabitRangeView）。
         scope 为空 = 改顶部那对全局日期；否则是改某张习惯卡自己的窗口
         —— 同一份日历两处共用，靠 _calTabHabitRangeScope 区分写入目标。 */
      const rangeField = (which, win, scope) => {
        const d = which === "start" ? win.start : win.end;
        const open =
          this._calTabHabitRangePick === which &&
          (this._calTabHabitRangeScope || "") === scope;
        const wd = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
        return `<button class="north-caltab-habit-rfield${
          open ? " open" : ""
        }" data-caltab-rangebtn="${which}" data-caltab-rangescope="${escapeHtml(
          scope
        )}" data-tip="选择${which === "start" ? "开始" : "结束"}日期">${
          d.getMonth() + 1
        }月${d.getDate()}日 周${wd}</button>`;
      };
      const rangeCal = (which, win, scope) => {
        if (
          this._calTabHabitRangePick !== which ||
          (this._calTabHabitRangeScope || "") !== scope
        )
          return "";
        const view =
            this._calTabHabitRangeView instanceof Date
              ? this._calTabHabitRangeView
              : new Date();
          const y = view.getFullYear();
          const m = view.getMonth();
          const selKey = which === "start" ? win.startKey : win.endKey;
          const ws = this._calWeekStart();
          const first = new Date(y, m, 1);
          const lead =
            ws === 1
              ? first.getDay() === 0
                ? 6
                : first.getDay() - 1
              : first.getDay();
          const dim = new Date(y, m + 1, 0).getDate();
          const WD = ["日", "一", "二", "三", "四", "五", "六"];
          const weekHead = Array.from(
            { length: 7 },
            (_, i) => `<span>${WD[(ws + i) % 7]}</span>`
          ).join("");
          /* 网格：首行按每周起始日留出上月尾巴，末尾补下月开头 —— 邻月日子浅灰 */
          const total = Math.ceil((lead + dim) / 7) * 7;
          const start = new Date(y, m, 1 - lead);
          let cells = "";
          for (let i = 0; i < total; i++) {
            const dt = new Date(start);
            dt.setDate(start.getDate() + i);
            const key = this._calKey(dt);
            const cls = [];
            if (dt.getMonth() !== m) cls.push("is-out");
            if (key === todayKey) cls.push("is-today");
            if (key === selKey) cls.push("is-sel");
            cells += `<button type="button" class="${cls.join(
              " "
            )}" data-caltab-rangepick="${key}">${dt.getDate()}</button>`;
          }
          return `<div class="north-caltab-habit-rcal open" data-caltab-rcal="${which}">
                    <div class="north-caltab-habit-rcal-head">
                        <button type="button" class="north-caltab-habit-rcal-arrow" data-caltab-rangenav="prev" data-tip="上个月"><svg viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><use xlink:href="#iconLeft"></use></svg></button>
                        <span class="north-caltab-habit-rcal-title">${y}年${m + 1}月</span>
                        <button type="button" class="north-caltab-habit-rcal-arrow" data-caltab-rangenav="next" data-tip="下个月"><svg viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><use xlink:href="#iconRight"></use></svg></button>
                    </div>
                    <div class="north-caltab-habit-rcal-week">${weekHead}</div>
                    <div class="north-caltab-habit-rcal-grid">${cells}</div>
                </div>`;
      };
      if (period === "range") {
        toolbarHtml += `<div class="north-caltab-habit-range">${rangeField(
          "start",
          rangeWin,
          ""
        )}<span class="north-caltab-habit-range-sep">至</span>${rangeField(
          "end",
          rangeWin,
          ""
        )}${rangeCal("start", rangeWin, "")}${rangeCal("end", rangeWin, "")}</div>`;
      }
      toolbarHtml += `</div>`;

      /* 习惯卡上那枚「查看窗口」= 这个习惯在**范围模式**下看哪一段：
         viewOf(type) → 它自己配的那一段（没配过 = null，用顶部那对全局日期）
         段位（日 / 周 / 月 / 年 / 范围）始终由**顶部**统一驱动 —— 卡片不会因为
         配过窗口就赖在范围样式上不走，切到月视图就是月视图。 */
      const viewOf = (type) => this._habitViewRange(type);

      /* 卡片头那枚「查看窗口」胶囊：点开在卡片里就地展开设置条（不做浮层 ——
         卡片网格会裁掉溢出的东西）。没配过显示「默认」。 */
      const viewChip = (type, vw) =>
        `<button class="north-caltab-habit-period${
          vw ? " is-set" : ""
        }" type="button" data-caltab-habitview="${escapeHtml(
          type
        )        }" data-tip="${
          vw
            ? "查看窗口：范围模式下这张卡只看这一段"
            : "跟随顶部全局范围，点开可单独设置"
        }">${sicon("iconCalendar")}${escapeHtml(vw ? vw.label : "默认")}</button>`;

      /* 查看窗口设置条：预设一眼全在；选「自定义」再补一对起止日期。
         起止用的是顶部那套自绘日历（靠 _calTabHabitRangeScope 区分写入目标）。 */
      const viewPanel = (type, vw) => {
        if (this._calTabHabitViewOpen !== type) return "";
        const raw = (this.data.habitViews && this.data.habitViews[type]) || {};
        const cur = String(raw.preset || "");
        /* 自定义的起止：还没落成有效窗口时先用「当前生效的那一段」兜底，
           这样点开就看到眼下正在看的日子，而不是一对空白 */
        const win = vw || this._habitRangeWindow();
        const preBtn = (o) =>
          `<button type="button" class="${
            cur === o.value ? "on" : ""
          }" data-caltab-habitvpreset="${
            o.value
          }" data-caltab-habitvtype="${escapeHtml(type)}">${o.label}</button>`;
        const custom =
          cur === "custom"
            ? `<div class="north-caltab-habit-range">${rangeField(
                "start",
                win,
                type
              )}<span class="north-caltab-habit-range-sep">至</span>${rangeField(
                "end",
                win,
                type
              )}${rangeCal("start", win, type)}${rangeCal("end", win, type)}</div>`
            : "";
        return `<div class="north-caltab-habit-vpanel">
                <span class="north-caltab-habit-vlabel">查看窗口</span>
                <span class="north-caltab-habit-vpresets">${HABIT_VIEW_PRESETS.map(
                  preBtn
                ).join("")}</span>
                <span class="north-caltab-habit-vnote">只看这一段，别的习惯各看各的</span>
                ${custom}
            </div>`;
      };

      if (!types.length) {
        if (emptyByTask) {
          return `<div class="north-caltab-habit">
                ${toolbarHtml}
                <div class="north-caltab-habit-empty">
                    <div class="north-caltab-habit-empty-title">这些习惯都不是任务</div>
                    <div class="north-caltab-habit-empty-desc">当前开着「任务」，而挑中的习惯里没有一个是任务类型。再点一次「任务」可看全部习惯，或去「设置 → 任务设置」把某个习惯类型标成任务。</div>
                    <button class="north-caltab-habit-empty-btn" type="button" data-caltab-act="taskonly">看全部习惯</button>
                </div>
            </div>`;
        }
        return `<div class="north-caltab-habit">
                ${toolbarHtml}
                <div class="north-caltab-habit-empty">
                    <div class="north-caltab-habit-empty-title">还没有设置习惯</div>
                    <div class="north-caltab-habit-empty-desc">去「设置 → 习惯设置」里点几个记录类型，挑中的类型会在这里一个类型一张卡地追踪。</div>
                    <button class="north-caltab-habit-empty-btn" type="button" data-caltab-act="settings">去设置</button>
                </div>
            </div>`;
      }

      let doneCount = 0;
      const cardHtml = (type, vw) => {
        const color = this._colorOf(type) || DEFAULT_TYPE_COLOR;
        /* 这个习惯自己的目标模型：单位 × 方向（好/坏）× 周期（日/周/月）× 目标值 */
        const cfg = this._habitConfig(type);
        /* 卡上显示的名字：配了别名就用别名（类型名是数据层的，改不得） */
        const label = cfg.alias || type;
        /* 形态由顶部段位定（p）。范围模式下这个习惯看哪一段：自己配过就用
           自己那段（跨年的日子由 _habitRangeData 按年合并），没配过就用
           顶部那对全局日期。配过窗口**不会**把卡片锁在范围样式上。 */
        const p = period;
        const win = p === "range" ? vw || rangeWin : null;
        const vy = win ? win.end.getFullYear() : year;
        const data = win
          ? this._habitRangeData(type, win)
          : this._habitYearData(type, year);
        const { days, totalCnt, totalMin } = data;
        const dayVal = (d) => this._habitDayValue(days, this._calKey(d), cfg);
        /* 「浅档」覆盖（设置里按习惯选）：等级 1 格子的浓度内联加深，
           直接压过共用的 .tt-lv1 —— 只影响这个习惯，别的习惯照旧。
           适中 = 32%，较深 = 45%；标准 = 不加任何内联样式（22%）。 */
        const lv1Attr = (lvl) => {
          if (lvl !== 1 || !cfg.lv1) return "";
          const mix = cfg.lv1 === "deep" ? 45 : 32;
          return ` style="background:color-mix(in srgb, ${escapeHtml(
            color
          )} ${mix}%, var(--b3-theme-background))"`;
        };

        /* 某一天的展示信息：当天成绩、本期累计、等级、气泡文案。
           累计口径与年热力完全一致：周目标按周重置、月目标按月重置，
           从周期头一天累到当天 —— 月 / 周 / 范围这些非年视图的格子
           全部从这里取数，保证几种视图是同一个口径，不会各算各的。 */
        const cellInfo = (dt) => {
          const key = this._calKey(dt);
          const raw = days[key];
          const off = this._habitOffState(cfg, key);
          const v = off ? 0 : dayVal(dt);
          let cum = cfg.goalUnit === "days" ? (v > 0 ? 1 : 0) : v;
          if (off) {
            /* 范围外的日子不参与累计，气泡直说状态，不冒充「未达标」 */
            return {
              key,
              raw,
              v,
              cum,
              lvl: 0,
              off,
              tip: `${key} · ${off < 0 ? "未开始" : "已结束"}`,
            };
          }
          if (cfg.period === "week") {
            for (
              let d = new Date(this._calTabWeekStartDate(dt));
              d < dt;
              d.setDate(d.getDate() + 1)
            ) {
              const dv = dayVal(d);
              cum += cfg.goalUnit === "days" ? (dv > 0 ? 1 : 0) : dv;
            }
          } else if (cfg.period === "month") {
            for (
              let d = new Date(dt.getFullYear(), dt.getMonth(), 1);
              d < dt;
              d.setDate(d.getDate() + 1)
            ) {
              const dv = dayVal(d);
              cum += cfg.goalUnit === "days" ? (dv > 0 ? 1 : 0) : dv;
            }
          }
          const lvl = this._habitLevelOf(cfg, v, cum);
          const tip = raw
            ? `${key} · ${this._fmtStatsDur(raw.min)} · ${raw.cnt} ${this._calUnit()}`
            : `${key} · 未记录`;
          const tipTail =
            cfg.period === "day"
              ? this._habitPeriodAchieved(cfg, v)
                ? "达标"
                : "未达标"
              : `本期累计 ${fmtN(cum)}/${fmtN(cfg.goal)}`;
          return { key, raw, v, cum, lvl, off: 0, tip: `${tip} · ${tipTail}` };
        };

        /* —— 非年周期的格子区（年热力走下面原有的那段） ——
           周 / 月两个周期已改走外面的 weekCardHtml / mcardHtml（都是卡片），
           卡片本身只剩 范围 / 年热力 两种格子区（周 / 月 / 日都改走外面的卡片构建器）。 */
        /* 范围：范围内每天一格流式铺开。跨年的窗口不再留空格 ——
           数据在 _habitRangeData 里把涉及的那几年合起来了。 */
        const mkRange = (w) => {
          const len = Math.round((w.end - w.start) / 86400000) + 1;
          if (len <= 0 || len > 366)
            return `<div class="north-caltab-habit-rnote">范围无效（最长 366 天）</div>`;
          let cells = "";
          for (let i = 0; i < len; i++) {
            const dt = new Date(w.start);
            dt.setDate(w.start.getDate() + i);
            const info = cellInfo(dt);
            const valTxt =
              cfg.unit === "min" ? this._fmtStatsDur(info.v) : `${fmtN(info.v)}`;
            cells += `<div class="north-caltab-habit-rcell${
              info.lvl ? " tt-lv" + info.lvl : ""
            }${
              info.off ? " is-off" : ""
            }${
              dt > now ? " is-future" : ""
            }"${lv1Attr(info.lvl)} data-caltab-habitday="${
              info.key
            }" data-tip="${escapeHtml(
              info.tip
            )}"><span class="north-caltab-habit-rcell-date">${dt.getMonth() + 1}/${
              dt.getDate()
            }</span><b class="north-caltab-habit-rcell-val">${valTxt}</b></div>`;
          }
          return `<div class="north-caltab-habit-rgrid">${cells}</div>`;
        };

        /* 总览里这一项算不算达成：按各自周期结算 —— 日目标看今天、
           周目标看本周、月目标看本月（好习惯 ≥ 目标，坏习惯 < 目标） */
        let achieved = false;
        if (cfg.period === "day") {
          achieved = this._habitPeriodAchieved(cfg, dayVal(new Date()));
        } else if (cfg.period === "week") {
          achieved = this._habitPeriodAchieved(
            cfg,
            this._habitPeriodSum(days, cfg, this._calTabWeekStartDate(new Date()), 7)
          );
        } else {
          achieved = this._habitPeriodAchieved(
            cfg,
            this._habitPeriodSum(
              days,
              cfg,
              new Date(vy, now.getMonth(), 1),
              new Date(vy, now.getMonth() + 1, 0).getDate()
            )
          );
        }
        if (achieved) doneCount += 1;
        const streak = this._habitStreak(days, vy, cfg);
        const longest = this._habitLongest(days, vy, cfg);
        /* 「本期成绩」一行：日目标 → 本月达标天数 / 已过天数；
           周目标 → 本周累计 / 目标；月目标 → 本月累计 / 目标 */
        const fmtN = (n) => Math.round(n * 10) / 10;
        let statLabel = "本月";
        let statDone = 0;
        let statGoal = 0;
        let statSuffix = "";
        if (cfg.period === "day") {
          const elapsed = vy === now.getFullYear() ? now.getDate() : new Date(vy, now.getMonth() + 1, 0).getDate();
          let mDone = 0;
          for (let d = 1; d <= elapsed; d++) {
            if (this._habitPeriodAchieved(cfg, dayVal(new Date(vy, now.getMonth(), d)))) mDone += 1;
          }
          statDone = mDone;
          statGoal = elapsed;
          statSuffix = " 天";
        } else if (cfg.period === "week") {
          statLabel = "本周";
          statDone = this._habitPeriodSum(days, cfg, this._calTabWeekStartDate(new Date()), 7);
          statGoal = cfg.goal;
          statSuffix = cfg.goalUnit === "days" ? " 天" : "";
        } else {
          statDone = this._habitPeriodSum(
            days,
            cfg,
            new Date(vy, now.getMonth(), 1),
            new Date(vy, now.getMonth() + 1, 0).getDate()
          );
          statGoal = cfg.goal;
          statSuffix = cfg.goalUnit === "days" ? " 天" : "";
        }
        /* 格子区按周期分发：年 = 下面这段整年热力（原样保留），
           其余周期用上面几个构建器换成对应窗口的展示 */
        let heatHtml = "";
        if (p === "year") {
        /* 年格子：一整年铺成「列＝周、行＝星期日→六」，月份标在下方 ——
           版式与尺寸照抄统计视图那张「全年记录热力」（1:1 复刻 lumina 贡献图），
           只是配色换成这个习惯的类型色。年外的日子留空（透明，不占视觉）。 */
        const yearStart = new Date(vy, 0, 1);
        const gridStart = new Date(yearStart);
        /* 周日起始，与统计那张热力取周方式一致 */
        gridStart.setDate(yearStart.getDate() - yearStart.getDay());
        const weeks = Math.ceil(
          (Math.round((new Date(vy, 11, 31) - gridStart) / 86400000) + 1) / 7
        );
        const monthStart = new Array(12).fill(-1);
        const monthEnd = new Array(12).fill(-1);
        /* 周 / 月目标的格子色按「周期内累计进度」走：按时间顺序扫，
           周期键（周键 / 月键）一变就把累计清零。日目标用不到累计。 */
        let cum = 0;
        let cumKey = "";
        let heatCols = "";
        for (let w = 0; w < weeks; w++) {
          let col = "";
          for (let d = 0; d < 7; d++) {
            const dt = new Date(gridStart);
            dt.setDate(gridStart.getDate() + w * 7 + d);
            if (dt.getFullYear() !== vy) {
              col += '<i class="north-caltab-habit-cell is-blank"></i>';
              continue;
            }
            const key = this._calKey(dt);
            /* 时间范围外的日子：压淡 + 气泡直说状态（数据已在 _habitYearData 拦过，
               这里只管展示） */
            const off = this._habitOffState(cfg, key);
            /* raw = 当天的记录对象（tip 用它的次数 / 分钟）；v = 目标模型的成绩值 */
            const raw = days[key];
            const v = off ? 0 : dayVal(dt);
            /* 周期累计：周目标按周重置、月目标按月重置（日目标用不到） */
            if (cfg.period === "week") {
              const wk = this._calKey(this._calTabWeekStartDate(dt));
              if (wk !== cumKey) {
                cumKey = wk;
                cum = 0;
              }
              cum += cfg.goalUnit === "days" ? (v > 0 ? 1 : 0) : v;
            } else if (cfg.period === "month") {
              const mk = key.slice(0, 7);
              if (mk !== cumKey) {
                cumKey = mk;
                cum = 0;
              }
              cum += cfg.goalUnit === "days" ? (v > 0 ? 1 : 0) : v;
            }
            /* 这一天的等级：日目标比当天值与目标的倍数；
               周 / 月目标比周期内累计进度的步进带 */
            const lvl = this._habitLevelOf(cfg, v, cum);
            const mo = dt.getMonth();
            if (monthStart[mo] === -1) monthStart[mo] = w;
            monthEnd[mo] = w;
            const cls = ["north-caltab-habit-cell"];
            if (lvl) cls.push("tt-lv" + lvl);
            if (off) cls.push("is-off");
            const tip = off
              ? `${key} · ${off < 0 ? "未开始" : "已结束"}`
              : raw
                ? `${key} · ${this._fmtStatsDur(raw.min)} · ${raw.cnt} ${this._calUnit()}`
                : `${key} · 未记录`;
            const tipTail =
              off
                ? ""
                : cfg.period === "day"
                  ? this._habitPeriodAchieved(cfg, v)
                    ? "达标"
                    : "未达标"
                  : `本期累计 ${fmtN(cum)}/${fmtN(cfg.goal)}`;
            col += `<i class="${cls.join(
              " "
            )}"${lv1Attr(lvl)} data-caltab-habitday="${key}" data-tip="${escapeHtml(
              off ? tip : `${tip} · ${tipTail}`
            )}"></i>`;
          }
          heatCols += `<div class="north-caltab-habit-heatcol">${col}</div>`;
        }
        /* 月份标签按「那一月占的周列」居中，用百分比定位 —— 与统计热力同款算法 */
        const heatMonths = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"]
          .map((name, mi) => {
            if (monthStart[mi] === -1) return "";
            const mid = (monthStart[mi] + monthEnd[mi]) / 2;
            return `<span class="north-caltab-habit-heatmonth" style="left:${(
              ((mid + 0.5) / weeks) * 100
            ).toFixed(2)}%">${name}</span>`;
          })
          .join("");
        heatHtml = `<div class="north-caltab-habit-heat">
                    <div class="north-caltab-habit-heatcols">${heatCols}</div>
                    <div class="north-caltab-habit-heatmonths">${heatMonths}</div>
                </div>`;
        } else if (p === "range") {
          heatHtml = mkRange(win);
        }
        /* 等级说明按目标模型生成（色块用该习惯的类型色 --tt-c）：
           日目标（好）：等级k ≥ k×目标；日目标（坏）：达标 < 目标（不上色），等级k = 超标 k 倍起；
           周 / 月目标：等级1 = 有记录，等级2~5 = 本期累计 ≥25/50/75/100% 目标 */
        let legend = "";
        if (cfg.period === "day") {
          legend = [1, 2, 3, 4, 5]
            .map(
              (k) =>
                `<span><i class="north-caltab-habit-cell tt-lv${k}"${
                  k === 1 ? lv1Attr(1) : ""
                }></i>${
                  cfg.dir === "bad" ? "超标 ≥" : "≥"
                } ${habitUnitLabel(cfg.unit, fmtN(k * cfg.goal))}</span>`
            )
            .join("");
          if (cfg.dir === "bad") {
            legend =
              `<span><i class="north-caltab-habit-cell"></i>达标 &lt; ${habitUnitLabel(
                cfg.unit,
                fmtN(cfg.goal)
              )}</span>` + legend;
          }
        } else {
          const bandLabels = [
            [1, "有记录"],
            [2, "≥ 25%"],
            [3, "≥ 50%"],
            [4, "≥ 75%"],
            [5, "≥ 100%"],
          ];
          legend = bandLabels
            .map(
              ([lv, txt]) =>
                `<span><i class="north-caltab-habit-cell tt-lv${lv}"${
                  lv === 1 ? lv1Attr(1) : ""
                }></i>等级${lv} ${txt}</span>`
            )
            .join("");
          legend += `<span>（按${cfg.period === "week" ? "周" : "月"}累计${
            cfg.goalUnit === "days" ? "天数" : ""
          }，目标 ${fmtN(cfg.goal)}${cfg.goalUnit === "days" ? " 天" : ""}）</span>`;
        }
        /* 打卡进度：统计行里一项，详细统计放悬浮气泡。气泡是富文本：
           本周 / 本月各一行（药丸标签 + 数值加粗，负完成率标红）。
           只在今年显示。 */
        let pstatTip = "";
        if (vy === now.getFullYear()) {
          const line = (label, s) => {
            const avg = s.days > 0 ? s.total / s.days : 0;
            const total =
              cfg.unit === "min" ? this._fmtStatsDur(s.total) : `${fmtN(s.total)} 次`;
            const avgTxt =
              cfg.unit === "min" ? this._fmtStatsDur(avg) : `${fmtN(avg)} 次`;
            const neg = s.rate != null && s.rate < 0;
            return `<div class="tip-line"><i class="tip-tag">${label}</i>打卡 <b>${s.check}</b> 天 · 完成率 <b${
              neg ? ' class="neg"' : ""
            }>${s.rate == null ? "—" : `${s.rate}%`}</b> · 共 <b>${total}</b> · 未达标 <b>${
              s.miss == null ? "—" : s.miss
            }</b> 期 · 日均 <b>${avgTxt}</b></div>`;
          };
          const wS = this._habitPeriodStats(
            days,
            cfg,
            this._calTabWeekStartDate(new Date()),
            7,
            now
          );
          const mLen = new Date(vy, now.getMonth() + 1, 0).getDate();
          const mS = this._habitPeriodStats(
            days,
            cfg,
            new Date(vy, now.getMonth(), 1),
            mLen,
            now
          );
          pstatTip = `${line("本周", wS)}${line("本月", mS)}`;
        }
        return `<div class="north-caltab-habit-card" style="--tt-c:${escapeHtml(color)}">
                <div class="north-caltab-habit-head">
                    <span class="north-caltab-habit-name"><i class="north-caltab-habit-dot"></i>${escapeHtml(
                      label
                    )}<span class="north-caltab-habit-goal">${habitGoalText(
          cfg
        )}</span>${rangeBadge(cfg)}${p === "range" ? viewChip(type, vw) : ""}</span>
                    <span class="north-caltab-habit-stats">
                        <span>${sicon("iconPlugZap")}连续 <b>${streak.n}</b> ${streak.unit}</span>
                        <span>${sicon("iconStar")}最长 <b>${longest.n}</b> ${longest.unit}</span>
                        <span>${sicon("iconCalendar")}${statLabel} <b>${fmtN(statDone)}</b>/${fmtN(statGoal)}${statSuffix}</span>${
          pstatTip
            ? `<span class="north-caltab-habit-progress" data-tip-html="${escapeHtml(pstatTip)}"><svg class="north-caltab-habit-sicon" viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><path d="M4 20V10h3v10H4zm6.5 0V4h3v16h-3zM17 20v-7h3v7h-3z"/></svg>打卡进度</span>`
            : ""
        }
                        <span>${sicon("iconCheck")}${totalCnt} ${this._calUnit()} · 共 <b>${this._fmtStatsDur(
          totalMin
        )}</b></span>
                    </span>
                </div>
                ${p === "range" ? viewPanel(type, vw) : ""}
                <div class="north-caltab-habit-heat">${heatHtml}</div>
                ${
                  p === "year" || p === "range"
                    ? `<div class="north-caltab-habit-legend">${legend}</div>`
                    : ""
                }
            </div>`;
      };

      /* —— 周视图：一个面板、一行一个习惯（对齐参考 App 的周打卡列表） ——
         左边 = 类型色头像（名字首字）+ 名字，右边 = 7 个打卡圆点。
         头部总览的「本期达成 x/y」要继续有数：这里按各习惯自己的目标模型
         判断当前这一期是否达成，与 cardHtml 里的口径一致。 */
      const achievedNow = (type) => {
        const cfg = this._habitConfig(type);
        const { days } = this._habitYearData(type, year);
        if (cfg.period === "day") {
          return this._habitPeriodAchieved(
            cfg,
            this._habitDayValue(days, this._calKey(new Date()), cfg)
          );
        }
        if (cfg.period === "week") {
          return this._habitPeriodAchieved(
            cfg,
            this._habitPeriodSum(days, cfg, this._calTabWeekStartDate(new Date()), 7)
          );
        }
        return this._habitPeriodAchieved(
          cfg,
          this._habitPeriodSum(
            days,
            cfg,
            new Date(year, now.getMonth(), 1),
            new Date(year, now.getMonth() + 1, 0).getDate()
          )
        );
      };
      /* —— 周视图：一个习惯一张卡（与月卡同一套卡片语言） ——
         头 = 头像 + 名字 + 目标小字；身 = 7 列打卡圆点（每列圆点 + 星期小字）；
         脚 = 本周打卡 / 达标天数。顶部总览的「本期达成 x/y」继续有数。 */
      const weekCardHtml = (type) => {
        const color = this._colorOf(type) || DEFAULT_TYPE_COLOR;
        const cfg = this._habitConfig(type);
        const label = cfg.alias || type;
        const { days } = this._habitYearData(type, year);
        const dayVal = (d) => this._habitDayValue(days, this._calKey(d), cfg);
        const WD = ["日", "一", "二", "三", "四", "五", "六"];
        const w0 = this._calTabWeekStartDate(anchor);
        let cells = "";
        let hitDays = 0;
        let okDays = 0;
        for (let i = 0; i < 7; i++) {
          const dt = new Date(w0);
          dt.setDate(w0.getDate() + i);
          const key = this._calKey(dt);
          const raw = days[key];
          if (raw) {
            hitDays += 1;
            if (this._habitPeriodAchieved(cfg, dayVal(dt))) okDays += 1;
          }
          cells += `<div class="north-caltab-habit-wcol">${dotCell(
            dt,
            raw,
            ["north-caltab-habit-wdot"],
            key,
            cfg
          )}<span class="north-caltab-habit-wdow">周${WD[dt.getDay()]}</span></div>`;
        }
        if (achievedNow(type)) doneCount += 1;
        return `<div class="north-caltab-habit-mcard north-caltab-habit-wcard" style="--tt-c:${escapeHtml(
          color
        )}">
                <div class="north-caltab-habit-mcard-head">${avatar(
                  color,
                  label
                )}<span class="north-caltab-habit-mcard-name">${escapeHtml(
          label
        )}</span><span class="north-caltab-habit-mcard-goal">${escapeHtml(
          habitGoalText(cfg)
        )}</span>${rangeBadge(cfg)}</div>
                <div class="north-caltab-habit-weekrow">${cells}</div>
                <div class="north-caltab-habit-mfoot"><span>${sicon(
                  "iconCheck"
                )}打卡 <b>${hitDays}</b> 天</span><span>${sicon(
          "iconCalendar"
        )}达标 <b>${okDays}</b> 天</span></div>
            </div>`;
      };

      /* —— 月视图：一个习惯一张卡（对齐参考 App 的月打卡卡） ——
         头 = 头像 + 名字，身 = 按真实日历排的 7 列打卡方格，
         脚 = 打卡天数 / 达标天数（达标按各自目标模型，坏习惯方向照算）。 */
      const mcardHtml = (type) => {
        const color = this._colorOf(type) || DEFAULT_TYPE_COLOR;
        const cfg = this._habitConfig(type);
        const label = cfg.alias || type;
        const { days } = this._habitYearData(type, year);
        const dayVal = (d) => this._habitDayValue(days, this._calKey(d), cfg);
        const y = anchor.getFullYear();
        const m = anchor.getMonth();
        const dim = new Date(y, m + 1, 0).getDate();
        const first = new Date(y, m, 1);
        const ws = this._calWeekStart();
        const lead =
          ws === 1
            ? first.getDay() === 0
              ? 6
              : first.getDay() - 1
            : first.getDay();
        let cells = "";
        for (let i = 0; i < lead; i++)
          cells += `<i class="north-caltab-habit-msq is-blank"></i>`;
        let hitDays = 0;
        let okDays = 0;
        for (let d = 1; d <= dim; d++) {
          const dt = new Date(y, m, d);
          const key = this._calKey(dt);
          const raw = days[key];
          if (raw) {
            hitDays += 1;
            if (this._habitPeriodAchieved(cfg, dayVal(dt))) okDays += 1;
          }
          cells += dotCell(dt, raw, ["north-caltab-habit-msq"], key, cfg);
        }
        const trail = (7 - ((lead + dim) % 7)) % 7;
        for (let i = 0; i < trail; i++)
          cells += `<i class="north-caltab-habit-msq is-blank"></i>`;
        if (achievedNow(type)) doneCount += 1;
        return `<div class="north-caltab-habit-mcard" style="--tt-c:${escapeHtml(
          color
        )}">
                <div class="north-caltab-habit-mcard-head">${avatar(
                  color,
                  label
                )}<span class="north-caltab-habit-mcard-name">${escapeHtml(
          label
        )}</span><span class="north-caltab-habit-mcard-goal">${escapeHtml(
          habitGoalText(cfg)
        )}</span>${rangeBadge(cfg)}</div>
                <div class="north-caltab-habit-mcal">${cells}</div>
                <div class="north-caltab-habit-mfoot"><span>${sicon(
                  "iconCheck"
                )}打卡 <b>${hitDays}</b> 天</span><span>${sicon(
          "iconCalendar"
        )}达标 <b>${okDays}</b> 天</span></div>
            </div>`;
      };

      /* —— 日视图：一个习惯一张卡（与周 / 月同一套卡片语言） ——
         特写「锚点那一天」：大号成绩 + 达标徽标 + 目标进度条 + 底部统计。
         徽标口径与旧版一致：日目标看当天，坏习惯不达标时显示「未达标」。 */
      const dayCardHtml = (type) => {
        const color = this._colorOf(type) || DEFAULT_TYPE_COLOR;
        const cfg = this._habitConfig(type);
        const label = cfg.alias || type;
        const { days } = this._habitYearData(type, year);
        const v = this._habitDayValue(days, this._calKey(anchor), cfg);
        const raw = days[this._calKey(anchor)];
        const ok = this._habitPeriodAchieved(cfg, v);
        const badge = ok ? "达标" : cfg.dir === "bad" ? "超标" : "未达标";
        const r1 = (n) => Math.round(n * 10) / 10;
        const valTxt =
          cfg.unit === "min" ? this._fmtStatsDur(v) : `${r1(v)} 次`;
        const goal = cfg.goal > 0 ? cfg.goal : 0;
        const pct =
          goal > 0 ? Math.min(100, Math.round((v / goal) * 100)) : v > 0 ? 100 : 0;
        if (achievedNow(type)) doneCount += 1;
        return `<div class="north-caltab-habit-mcard north-caltab-habit-dcard" style="--tt-c:${escapeHtml(
          color
        )}">
                <div class="north-caltab-habit-mcard-head">${avatar(
                  color,
                  label
                )}<span class="north-caltab-habit-mcard-name">${escapeHtml(
          label
        )}</span><span class="north-caltab-habit-mcard-goal">${escapeHtml(
          habitGoalText(cfg)
        )}</span>${rangeBadge(cfg)}</div>
                <div class="north-caltab-habit-dmain"><b class="north-caltab-habit-dval">${valTxt}</b><span class="north-caltab-habit-dbadge ${
                  ok ? "ok" : "no"
                }">${badge}</span></div>
                <div class="north-caltab-habit-dgoarrow"><div class="north-caltab-habit-dtrack"><i style="width:${pct}%"></i></div><span class="north-caltab-habit-dfrac">${r1(
                  v
                )}/${r1(goal)}</span></div>
                <div class="north-caltab-habit-mfoot"><span>${sicon(
                  "iconCheck"
                )}${raw ? raw.cnt : 0} ${this._calUnit()}</span><span>${sicon(
          "iconCalendar"
        )}共 <b>${this._fmtStatsDur(raw ? raw.min : 0)}</b></span></div>
            </div>`;
      };

      /* 周 / 月 / 日下习惯条目换皮，年 / 范围仍走 cardHtml；
         三种周期都是卡片网格，分组节内同样生效。
         形态只看**顶部段位**（这是「看哪种」的开关），所以整屏一定是一致的；
         各习惯自己的「查看窗口」只在范围模式下换掉那一段的日子。 */
      const itemsHtml = (list) => {
        if (period === "week")
          return `<div class="north-caltab-habit-mcards">${list
            .map(weekCardHtml)
            .join("")}</div>`;
        if (period === "month")
          return `<div class="north-caltab-habit-mcards">${list
            .map(mcardHtml)
            .join("")}</div>`;
        if (period === "day")
          return `<div class="north-caltab-habit-mcards">${list
            .map(dayCardHtml)
            .join("")}</div>`;
        return list.map((t) => cardHtml(t, viewOf(t))).join("");
      };

      /* 分组分节：**至少有一个习惯真正进了分组**才启用分节展示 ——
         只建了组但一个成员都没点进去时（组是空壳），习惯页保持原来的平铺。
         启用后各组按设置顺序各占一节；**没归组的习惯不装进任何「未分组」面板**，
         就按原来的样子平铺，排在各分组后面 —— 没分组 = 正常展示。
         顶部总览仍然统计全部习惯。 */
      const groupNames = this._habitGroupList();
      let bodyHtml;
      const grouped = [];
      let groupedCount = 0;
      groupNames.forEach((gname) => {
        const members = types.filter((t) => this._habitGroupOf(t) === gname);
        if (!members.length) return;
        grouped.push({ name: gname, members });
        groupedCount += members.length;
      });
      /* 组合本周进度：周期 = 当前周（与「每周 N 天」目标同一套口径，_calTabWeekStartDate）。
         单个习惯：应完成 = 本周已过天数 × 目标/7（折算，和月度分母同一算法），
         完成天数只数到今天；组合完成率 = 各习惯已完成 ÷ 应完成 求和。
         只在「今年」显示 —— 翻到别的年份时「本周剩余」没有意义。 */
      const isThisYear = year === now.getFullYear();
      /* 收起 / 展开共用的小箭头（内联 path，不依赖思源图标清单） */
      const chevSvg =
        '<svg class="north-caltab-habit-chev" viewBox="0 0 24 24" width="12" height="12"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      /* 「剩余 N 天」角标：跟着**顶部段位**走，看的是当前这段日子还剩几天没过 ——
         月视图数本月（月末天数 - 今天几号）、周视图数本周（7 - 已过天数，与
         「每周 N 天」目标同一套口径）、范围模式数窗口里今天之后还剩几天；
         日 / 年视图没有「补进度」的概念，不显示角标。
         文案带上段位前缀（本周剩余 / 本月剩余），一眼看出数的是哪一段；
         范围模式不加前缀（窗口就摆在旁边的日期字段里）。
         数出来的都是「还没过」的天数（今天不算），期中最后一天显示「最后 1 天」；
         范围已经结束（今天在窗口之后）时同样不显示。 */
      const leftPrefix =
        period === "week" ? "本周" : period === "month" ? "本月" : "";
      const leftLabel = (left) =>
        left == null || left < 0
          ? ""
          : left > 0
            ? `${leftPrefix}剩余 ${left} 天`
            : `${leftPrefix}最后 1 天`;
      const periodLeft = (() => {
        const t0 = new Date();
        t0.setHours(0, 0, 0, 0);
        if (period === "month") {
          const dim = new Date(t0.getFullYear(), t0.getMonth() + 1, 0).getDate();
          return dim - t0.getDate();
        }
        if (period === "week") {
          const ws = this._calTabWeekStartDate(t0);
          const elapsed = Math.min(
            7,
            Math.max(1, Math.round((t0 - ws) / 86400000) + 1)
          );
          return 7 - elapsed;
        }
        if (period === "range") {
          const win = rangeWin || this._habitRangeWindow();
          return Math.round((win.end - t0) / 86400000);
        }
        return null;
      })();

      /* 每个习惯「自己那个周期」的当前进度：
         日目标 → 本周达标天数 / 本周已过天数；周目标 → 本周累计 / 目标；
         月目标 → 本月累计 / 目标。分组汇总按各习惯自己的周期算，
         所以汇总条标题是「本期」而不是「本周」。 */
      const progOf = (type) => {
        const cfg = this._habitConfig(type);
        const { days } = this._habitYearData(type, year);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const ws = this._calTabWeekStartDate(today);
        const wElapsed = Math.min(
          7,
          Math.max(1, Math.round((today - ws) / 86400000) + 1)
        );
        if (cfg.period === "day") {
          let done = 0;
          for (let i = 0; i < wElapsed; i++) {
            const d = new Date(ws);
            d.setDate(ws.getDate() + i);
            if (
              this._habitPeriodAchieved(
                cfg,
                this._habitDayValue(days, this._calKey(d), cfg)
              )
            )
              done += 1;
          }
          return {
            done,
            goal: wElapsed,
            pct: Math.min(100, Math.round((done / wElapsed) * 100)),
            suffix: " 天",
          };
        }
        const cum =
          cfg.period === "week"
            ? this._habitPeriodSum(days, cfg, ws, 7)
            : this._habitPeriodSum(
                days,
                cfg,
                new Date(today.getFullYear(), today.getMonth(), 1),
                today.getDate()
              );
        return {
          done: cum,
          goal: cfg.goal,
          pct: Math.min(100, Math.round((cum / (cfg.goal || 1)) * 100)),
          suffix: cfg.goalUnit === "days" ? " 天" : "",
        };
      };
      const fmtP = (n) => Math.round(n * 10) / 10;

      /* 组合统计：完成率 = 各习惯自己周期进度的平均值；卡与展开节共用。
         「剩余天数」角标用 periodLeft（跟着顶部段位走），不跟单个习惯的周期。 */
      const gstats = (members) => {
        let s = 0;
        members.forEach((t) => {
          s += progOf(t).pct;
        });
        return {
          rate: members.length ? Math.round(s / members.length) : 0,
          left: periodLeft,
        };
      };

      /* 迷你进度行：名称 / 类型色进度条 / 百分比 / 本期进度÷目标 */
      const miniRow = (t) => {
        const w = progOf(t);
        const color = this._colorOf(t) || DEFAULT_TYPE_COLOR;
        return `<div class="north-caltab-habit-gsum-item" style="--tt-c:${escapeHtml(color)}">
                    <span class="north-caltab-habit-gsum-name">${escapeHtml(
                      this._habitConfig(t).alias || t
                    )}</span>
                    <div class="north-caltab-habit-gsum-track"><i style="width:${w.pct}%"></i></div>
                    <span class="north-caltab-habit-gsum-pct">${w.pct}%</span>
                    <span class="north-caltab-habit-gsum-frac">${fmtP(w.done)}/${fmtP(
          w.goal
        )}${w.suffix}</span>
                </div>`;
      };

      /* 展开态：节头下那条汇总 */
      const gsumHtml = (members) => {
        const s = gstats(members);
        return `<div class="north-caltab-habit-gsum">
                <div class="north-caltab-habit-gsum-row">
                    <span class="north-caltab-habit-gsum-label">本期</span>
                    <b class="north-caltab-habit-gsum-rate">${s.rate}%</b>
                    <div class="north-caltab-habit-gsum-track is-main"><i style="width:${s.rate}%"></i></div>
                    ${leftLabel(s.left) ? `<span class="north-caltab-habit-gsum-left">${leftLabel(s.left)}</span>` : ""}
                </div>
                <div class="north-caltab-habit-gsum-items">${members
                  .map(miniRow)
                  .join("")}</div>
            </div>`;
      };

      /* 收起态紧凑卡：整卡点击展开（data-habitgrp-toggle），
         卡上 = 组名 + 鼓励语 + 完成率 + 剩余天数 + 每个习惯的迷你进度 */
      const gcardHtml = (g) => {
        const s = gstats(g.members);
        const desc = this._habitGroupDesc(g.name);
        return `<div class="north-caltab-habit-gcard" data-habitgrp-toggle="${escapeHtml(
          g.name
        )}">
                <div class="north-caltab-habit-gcard-head">
                    <b class="north-caltab-habit-gcard-rate">${s.rate}%</b>
                    ${leftLabel(s.left) ? `<span class="north-caltab-habit-gsum-left">${leftLabel(s.left)}</span>` : ""}
                    ${chevSvg}
                </div>
                <div class="north-caltab-habit-gcard-name">${escapeHtml(g.name)}</div>
                ${
                  desc
                    ? `<div class="north-caltab-habit-gcard-desc">${escapeHtml(desc)}</div>`
                    : ""
                }
                <div class="north-caltab-habit-gsum-items">${g.members
                  .map(miniRow)
                  .join("")}</div>
            </div>`;
      };

      /* 展开态节：节头可点回收起（同一个 data-habitgrp-toggle） */
      const secHtml = (g) =>
        `<div class="north-caltab-habit-sec">
                <div class="north-caltab-habit-sec-head" data-habitgrp-toggle="${escapeHtml(
                  g.name
                )}"><span class="north-caltab-habit-sec-name">${escapeHtml(
          g.name
        )}</span><span class="north-caltab-habit-sec-count">${g.members.length} 个习惯</span>${
          this._habitGroupDesc(g.name)
            ? `<span class="north-caltab-habit-sec-desc">${escapeHtml(
                this._habitGroupDesc(g.name)
              )}</span>`
            : ""
        }<span class="north-caltab-habit-sec-chev">${chevSvg}</span></div>
                ${isThisYear ? gsumHtml(g.members) : ""}
                ${itemsHtml(g.members)}
            </div>`;

      if (!groupedCount) {
        bodyHtml = itemsHtml(types);
      } else {
        /* 收起的组排成自适应卡片网格（宽屏三列、窄屏自动降列），
           展开的组按原样整节展示，各自保持设置里的组顺序 */
        const cards = [];
        const secs = [];
        grouped.forEach((g) => {
          /* 历史年份一律走展开态 —— 那年没有「本周」，卡片上的进度没有意义 */
          if (isThisYear && !this._habitGroupOpen(g.name))
            cards.push(gcardHtml(g));
          else secs.push(secHtml(g));
        });
        /* 没归组的习惯：正常卡片直接垫在分组后面，不套节 */
        const rest = types.filter(
          (t) => !grouped.some((g) => g.members.indexOf(t) >= 0)
        );
        bodyHtml =
          (cards.length
            ? `<div class="north-caltab-habit-gcards">${cards.join("")}</div>`
            : "") +
          secs.join("") +
          (rest.length ? itemsHtml(rest) : "");
      }

      /* 顶部那行：只要有一个习惯不是日目标，说「今日完成」就不诚实了 ——
         这时改成「本期达成」（日目标看今天、周目标看本周、月目标看本月）。 */
      const allDaily = types.every((t) => this._habitConfig(t).period === "day");
      const pct = Math.round((doneCount / types.length) * 100);
      return `<div class="north-caltab-habit">
            ${toolbarHtml}
            <div class="north-caltab-habit-sum">
                <span class="north-caltab-habit-sum-text">${
                  allDaily ? "今日完成" : "本期达成"
                } <b>${doneCount}</b> / ${types.length}</span>
                <div class="north-caltab-habit-sum-track"><i style="width:${pct}%"></i></div>
            </div>
            ${this._habitChainSectionHtml()}
            ${bodyHtml}
        </div>`;
    }

    /* 时间轴视图结构（周 / 三日共用一段代码）：表头（星期 + 日期，今天沿用月视图
       那枚圆角方块徽标）+ 正文（左时间刻度 + N 天列）。
       列数由 --tt-wv-cols 传给样式表，所以「7 列」和「3 列」不需要各写一份 ——
       两个视图的事件排版、小时刻度、今天徽标全都只有一份实现，不会慢慢走样。
       表头不放在滚动容器里，所以滚动时它固定不动；
       刻度列宽度由 --tt-wv-gutter 统一控制、表头与正文共用，竖线才对得上。 */
    _buildCalendarTimelineHtml(days, byDate, todayKey) {
      /* 星期文字按日期自己算：连续几天的星期本来就是顺序的，
         这样 7 天和 3 天不用各传一份名字进来（结果与 _calWeekNames 一致）。 */
      const WD = ["日", "一", "二", "三", "四", "五", "六"];
      const headCells = days
        .map((d) => {
          const isToday = this._calKey(d) === todayKey;
          return `<span class="north-caltab-wv-dayname${
            isToday ? " today" : ""
          }"><span class="north-caltab-wv-wd">周${WD[d.getDay()]}</span><span class="north-caltab-num">${d.getDate()}</span></span>`;
        })
        .join("");

      /* 先把各天的记录解析排序，再据此估「弹性小时高」——
         记录密集的小时自动撑高，刻度、小时线、事件块全用这一份几何，
         挤在一起的记录上下排开、也不会和刻度线错位。 */
      const parsedByDate = {};
      days.forEach((d) => {
        const key = this._calKey(d);
        parsedByDate[key] = this._parseCalTimelineRecords(byDate[key] || []);
      });
      const layout = this._calTimelineLayout(parsedByDate, days);
      /* 初始滚动（挂载后滚到早上 7 点）要用同一份几何换算像素 */
      this._calTabWvLayout = layout;

      /* 刻度只写 0 ~ 23 点的起点，不写 24:00 —— 那是容器底边，写了会贴着边被切。
         标签落在自己那条线下方 2px，读起来是「这一小时从几点开始」。 */
      let hours = "";
      for (let h = 0; h < 24; h++) {
        hours += `<span class="north-caltab-wv-hour" style="top:${
          layout.cum[h] + 2
        }px">${pad2(h)}:00</span>`;
      }

      /* 小时线单独一层横跨所有列（小时高可变后不再等距，平铺背景画不了）：
         0 点那条不画 —— 表头的 border-bottom 就是它；24:00 是容器底边也不画。 */
      let lines = "";
      for (let h = 1; h < 24; h++) {
        lines += `<i style="top:${layout.cum[h]}px"></i>`;
      }

      const cols = days
        .map((d) => {
          const dKey = this._calKey(d);
          const events = this._buildCalendarTimelineEvents(
            parsedByDate[dKey],
            layout
          ).join("");
          return `<div class="north-caltab-wv-col" data-date="${dKey}">${events}</div>`;
        })
        .join("");

      /* --tt-wv-total / --tt-wv-cols 从这里写进 CSS：整天高度与列数都只有 JS 这一个来源，
         样式表里的列高、刻度列高、网格列数都读它们，不会两边写岔。 */
      return `<div class="north-caltab-weekview" style="--tt-wv-total:${layout.total}px;--tt-wv-cols:${days.length}">
                <div class="north-caltab-wv-head">
                    <span class="north-caltab-wv-headgap"></span>
                    ${headCells}
                </div>
                <div class="north-caltab-wv-body" id="northCaltabWeekBody">
                    <div class="north-caltab-wv-lines">${lines}</div>
                    <div class="north-caltab-wv-gutter">${hours}</div>
                    ${cols}
                </div>
            </div>`;
    }

    /* 渲染 Dock 日历区：默认折叠，即原本的本周周历条。
       animate 为 true 时（用户点展开或收起）做一次高度过渡。 */
    _renderLifeLogDockCalendar(root, animate) {
      const strip = root.querySelector("#lifelog-dock-week-strip");
      if (!strip) return;
      const expanded = !!this._lifelogDockCalExpanded;
      const html = expanded ? this._buildLifeLogDockMonthHtml() : this._buildLifeLogDockWeekHtml();
      const reduce =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      /* 元素不可见（高度为 0）时量不出高度，直接切换更稳 */
      if (!animate || reduce || !strip.offsetHeight) {
        this._stopCalAnim(strip);
        strip.classList.toggle("is-expanded", expanded);
        strip.innerHTML = html;
        return;
      }

      const from = strip.offsetHeight;
      const to = this._measureCalHeight(strip, html, expanded);
      const token = (this._lifelogDockCalAnimToken = (this._lifelogDockCalAnimToken || 0) + 1);

      strip.classList.toggle("is-expanded", expanded);
      strip.classList.add("is-animating");
      strip.style.maxHeight = from + "px";
      /* 展开时立刻换成月历，做出自上而下展开的效果；
         收起时先保留月历，等动画结束再换，否则会看到内容提前跳成周历条 */
      if (expanded) strip.innerHTML = html;
      void strip.offsetHeight;
      strip.style.maxHeight = to + "px";

      const finish = () => {
        /* 被新一次切换顶掉时不要再收尾，否则会把新一轮的内联高度清掉 */
        if (this._lifelogDockCalAnimToken !== token) return;
        if (!expanded) strip.innerHTML = html;
        this._stopCalAnim(strip);
      };
      if (strip._calAnimEnd) strip.removeEventListener("transitionend", strip._calAnimEnd);
      const onEnd = (e) => {
        if (e.target === strip && e.propertyName === "max-height") finish();
      };
      strip._calAnimEnd = onEnd;
      strip.addEventListener("transitionend", onEnd);
      /* 兜底：起止高度相同或过渡被跳过时不会触发 transitionend */
      setTimeout(finish, 420);
    }

    /* 清理过渡期间挂在容器上的内联状态与监听 */
    _stopCalAnim(strip) {
      strip.classList.remove("is-animating");
      strip.style.maxHeight = "";
      if (strip._calAnimEnd) {
        strip.removeEventListener("transitionend", strip._calAnimEnd);
        strip._calAnimEnd = null;
      }
    }

    /* 离屏量一次目标内容的高度。
       用 max-height 做过场（与 box-sizing 无关，最稳），所以必须知道终点高度，
       否则只能给一个很大的上限值，缓动会被拉平、看起来不均匀。 */
    _measureCalHeight(strip, html, expanded) {
      const probe = document.createElement("div");
      probe.className = "north-lifelog-calendar-week-strip" + (expanded ? " is-expanded" : "");
      probe.style.cssText =
        "position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;overflow:hidden;";
      probe.style.width = strip.clientWidth + "px";
      probe.style.boxSizing = "border-box";
      probe.innerHTML = html;
      strip.parentNode.appendChild(probe);
      const h = probe.offsetHeight;
      probe.remove();
      if (!expanded) return h;
      /* 展开态外面还套着 62vh 的上限，终点不能超过它，否则收尾时会跳一下 */
      const cap = Math.round(window.innerHeight * 0.62);
      return Math.min(h, cap);
    }

    /* 折叠态：本周周历条 + 顶部一行「年月 + 第几周」与展开按钮 */
    _buildLifeLogDockWeekHtml() {
      const today = new Date();
      const todayKey = this._calKey(today);
      const ws = this._calWeekStart();
      const names = this._calWeekNames(ws);
      const first = new Date(today);
      first.setHours(0, 0, 0, 0);
      first.setDate(first.getDate() + (ws === 1 ? (today.getDay() === 0 ? -6 : 1 - today.getDay()) : -today.getDay()));
      const byDate = this._calRecordsByDate();
      let headerCells = "";
      let cells = "";
      for (let i = 0; i < 7; i++) {
        const d = new Date(first);
        d.setDate(first.getDate() + i);
        const dKey = this._calKey(d);
        const holiday = SOLAR_HOLIDAYS[d.getMonth() + 1 + "-" + d.getDate()] || "";
        const cls = ["north-lifelog-calendar-day-cell"];
        if (dKey === todayKey) cls.push("today");
        if (d.getDay() === 0 || d.getDay() === 6) cls.push("weekend");
        if (dKey === this._lifelogDockDateFilter) cls.push("selected");
        headerCells += `<div class="north-lifelog-calendar-weekday-header">${names[i]}</div>`;
        cells += `<div class="${cls.join(" ")}" data-date="${dKey}" data-cal-day data-tip="${this._calDayTitle(d, (byDate[dKey] || []).length, this._calUnit())}">
                <span class="north-lifelog-calendar-day-num">${d.getDate()}</span>
                ${holiday ? '<span class="north-lifelog-calendar-day-sub">' + holiday + "</span>" : ""}
            </div>`;
      }
      return `
            <div class="north-lifelog-cal-head">
                <span class="north-lifelog-cal-caption">
                    <span class="north-lifelog-cal-title">${today.getFullYear()}年${today.getMonth() + 1}月</span>
                    <span class="north-lifelog-cal-week">第${this._calWeekNumber(today)}周</span>
                </span>
                <span class="north-lifelog-cal-nav">
                    <button class="north-lifelog-cal-toggle" data-cal-act="expand" data-tip="展开月历">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconDown"></use></svg>
                    </button>
                </span>
            </div>
            <div class="north-lifelog-calendar-weekday-row">${headerCells}</div>
            <div class="north-lifelog-calendar-day-row">${cells}</div>
        `;
    }

    /* 展开态：整月月历（固定 6 行 42 格，含农历副文本与记录圆点） */
    _buildLifeLogDockMonthHtml() {
      const anchor = this._lifelogDockCalAnchor instanceof Date ? this._lifelogDockCalAnchor : new Date();
      const year = anchor.getFullYear();
      const month = anchor.getMonth();
      const todayKey = this._calKey(new Date());
      const ws = this._calWeekStart();
      const names = this._calWeekNames(ws);
      const first = new Date(year, month, 1);
      const back = ws === 1 ? (first.getDay() === 0 ? 6 : first.getDay() - 1) : first.getDay();
      const start = new Date(year, month, 1 - back);
      /* 记录按日期归组，用于在格子里点出当天的类型色圆点 */
      const byDate = this._calRecordsByDate();
      const headerCells = names
        .map((w) => `<div class="north-lifelog-calendar-weekday-header">${w}</div>`)
        .join("");
      let cells = "";
      for (let i = 0; i < 42; i++) {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        const dKey = this._calKey(d);
        const sub = this._getLifelogCalendarSubtext(d);
        const cls = ["north-lifelog-cal-day"];
        if (d.getMonth() !== month) cls.push("other-month");
        if (d.getDay() === 0 || d.getDay() === 6) cls.push("weekend");
        if (dKey === todayKey) cls.push("today");
        if (dKey === this._lifelogDockDateFilter) cls.push("selected");
        let dots = "";
        const dayRecords = byDate[dKey] || [];
        dayRecords.slice(0, 3).forEach((r) => {
          const c = safeColor(this._dockTypeColor(r.type)) || "";
          dots += `<span class="north-lifelog-cal-dot"${c ? ' style="--tt-dot:' + c + '"' : ""}></span>`;
        });
        cells += `<div class="${cls.join(" ")}" data-date="${dKey}" data-cal-day data-tip="${this._calDayTitle(d, dayRecords.length)}">
                    <span class="north-lifelog-cal-num">${d.getDate()}</span>
                    <span class="north-lifelog-cal-sub${sub.festival ? " is-festival" : ""}">${sub.text}</span>
                    <span class="north-lifelog-cal-dots">${dots}</span>
                </div>`;
      }
      return `
            <div class="north-lifelog-cal-head">
                <span class="north-lifelog-cal-caption">
                    <span class="north-lifelog-cal-title">${year}年${month + 1}月</span>
                </span>
                <span class="north-lifelog-cal-nav">
                    <button class="north-lifelog-cal-navbtn" data-cal-act="prev" data-tip="上个月">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconLeft"></use></svg>
                    </button>
                    <button class="north-lifelog-cal-navbtn" data-cal-act="next" data-tip="下个月">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconRight"></use></svg>
                    </button>
                    <button class="north-lifelog-cal-toggle" data-cal-act="collapse" data-tip="收起月历">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconUp"></use></svg>
                    </button>
                </span>
            </div>
            <div class="north-lifelog-calendar-weekday-row">${headerCells}</div>
            <div class="north-lifelog-cal-grid">${cells}</div>
        `;
    }

    /* ============================================================
     * 日历标签页（思源主区域的一个 tab，不是 Dock 侧栏视图）
     * 由 _openCalendarTab() 打开，容器是 tab 的 element。
     * 宽度远大于侧栏，所以格子里直接铺当天的记录条目。
     * 数据来自设置里的「日历数据源」：LifeLog 记录（默认，读块属性）或
     * 思源里**创建的文档**（按 created 排）。两种数据都被归一化成同一套字段
     * （date / time / type / content），所以下面所有视图与弹窗都不用知道数据是哪来的
     * —— 唯一的入口是 _calSourceRecords()。
     * 工具栏（左年月 / 右「段位 + 翻页 + 今天」）所有视图共用，由 _calTabView 切换：
     *   月        —— 星期表头 + 固定 6 行网格，三个月堆叠起来连续滚动（见 _paintCalendarTab）；
     *   周/三/日  —— 左时间刻度 + 7 / 3 / 1 天列，记录按时间比例摆成块。
     *                三者共用 _buildCalendarTimelineHtml，列数由 --tt-wv-cols 交给 CSS，
     *                所以只有一份排版实现；差异全在 _calTimelineDays 的「几天 / 起点」。
     * 农历 / 节气 / 节日复用 Dock 那套现成方法。
     * ============================================================ */

    /* 打开（已打开则聚焦）日历标签页 */
    _openCalendarTab() {
      if (typeof openTab !== "function") {
        showMessage(`${NAME}：当前环境不支持打开标签页`);
        return;
      }
      openTab({
        app: this.app,
        custom: {
          id: this.name + CAL_TAB_TYPE,
          icon: "iconCalendar",
          title: `${NAME}日历`,
          data: {},
        },
      });
    }

    /* 按「创建时间」取本年创建的文档，归一化成与记录**同构**的数组
       （date / time / type / content / color），所以四个视图与当天弹窗全都不用改。

       几处刻意的写法：
       1. 只取 id / content / created / ial 四列。blocks.markdown 可能很大，
          原来那个 SELECT * 会把每篇正文都拖回来 —— 这是这条查询最大的开销。
          ial 是为了取文档图标（`icon="1f389"` 这种），不多拿一行正文。
       2. 年份边界在 JS 里算成字面量，不用 SQLite 的 now：一来 `now` 是 UTC，
          跟本地时间差 8 小时（晚上跑会算错年份边界）；二来字面量范围更利于走索引。
       3. created 是定长 `YYYYMMDDHHmmss`，切片比 new Date() 更稳 —— 不受时区影响。 */
    async _queryCalendarDocs() {
      const year = new Date().getFullYear();
      const from = `${year}0101000000`;
      const to = `${year + 1}0101000000`;
      const sql = `SELECT id, content, created, ial
                   FROM blocks
                   WHERE type = 'd'
                     AND created >= '${from}'
                     AND created < '${to}'
                   ORDER BY created DESC
                   LIMIT ${CAL_DOCS_LIMIT}`;
      let rows = [];
      try {
        const resp = await this._request("/api/query/sql", { stmt: sql });
        if (resp && resp.code === 0 && Array.isArray(resp.data)) rows = resp.data;
      } catch (e) {
        console.warn(`${NAME}：日历文档数据加载失败`, e);
      }
      const records = rows
        .map((r) => {
          const c = String(r.created || "");
          const date =
            c.length >= 8 ? `${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6, 8)}` : "";
          /* 文档也有创建时刻，直接当作它在时间轴上的位置，周 / 三日 / 日视图才摆得下 */
          const time = c.length >= 12 ? `${c.slice(8, 10)}:${c.slice(10, 12)}` : "";
          /* 文档图标在 ial 里：icon="1f389"（内置 emoji 的码位）
             或 icon="material/xx.svg"（data/emojis 下的图片） */
          const im = String(r.ial || "").match(/icon="([^"]+)"/);
          return {
            id: `cal_doc_${r.id}`,
            date,
            time,
            /* 给个类型名：悬停提示与色块都靠它，空着提示里会多出一个孤零零的冒号 */
            type: "文档",
            content: String(r.content || "").trim(),
            icon: im ? im[1] : "",
            color: "",
          };
        })
        .filter((r) => r.date);

      /* 图标颜色要读像素，是异步的。先把不重复的图标并起来算一遍 ——
         直接对每条记录跑一遍的话，几十篇同图标的文档会并发跑几十次同样的取色。 */
      const icons = Array.from(new Set(records.map((r) => r.icon).filter(Boolean)));
      await Promise.all(icons.map((ic) => this._iconColorOf(ic)));
      records.forEach((r) => {
        r.color = r.icon ? this._calIconColors.get(r.icon) || "" : "";
      });
      return records;
    }

    /* 日历条目的颜色：数据源自带的颜色（文档图标解析出来的）优先，
       没有就回落到原来那套「类型 → 颜色」。
       **日历标签页的三处引用都走这里**，Dock 那套仍直接用 _dockTypeColor。 */
    _calRecordColor(r) {
      return safeColor(r && r.color) || safeColor(this._dockTypeColor(r && r.type)) || "";
    }

    /* 内容里持久化的多行分隔符 <br>：展示时换成一个空格（单行更易读），
       存回去时换回 \n（让 textarea 真的显示成多行）。
       存储选 <br> 不是 \n 是因为 parseLine 的 `.+` 不跨换行 —— 存 \n 会被截断，
       改一次就只剩第一行；<br> 让整段在 LINE_RE 里仍是「一行」，
       round-trip 稳定。 */
    _brToSpace(s) {
      return String(s == null ? "" : s).replace(/<br\s*\/?>/gi, " ");
    }
    _nlToBr(s) {
      return String(s == null ? "" : s).replace(/\r?\n/g, "<br>");
    }
    _brToNl(s) {
      return String(s == null ? "" : s).replace(/<br\s*\/?>/gi, "\n");
    }

    /* 把图标值翻译成能直接显示的字符：emoji 码位 → 真实字符（让用户
       鼠标悬停就能看见解析到的是哪个图标，比看 DevTools 方便），
       自定义文件路径 → 文件名去扩展名。空图标返回空串。 */
    _iconHint(r) {
      const icon = r && r.icon;
      if (!icon) return "";
      if (/^[0-9a-f]{1,8}$/i.test(icon)) {
        try {
          return String.fromCodePoint(parseInt(icon, 16));
        } catch (e) {
          return "";
        }
      }
      return (icon.split("/").pop() || "").replace(/\.[^.]+$/, "");
    }

    /* 图标 → 颜色（带缓存）。取不到就返回空串，调用方自然会回落到类型色。 */
    async _iconColorOf(icon) {
      if (!icon) return "";
      if (this._calIconColors.has(icon)) return this._calIconColors.get(icon);
      let color = "";
      try {
        color = await this._sampleIconColor(icon);
      } catch (e) {
        console.warn(`${NAME}：解析文档图标颜色失败`, e);
      }
      this._calIconColors.set(icon, color);
      return color;
    }

    /* 把图标画到 canvas 上、读像素取代表色。
       这样拿到的颜色是「这个图标本身长什么样」（📕 偏红、🌿 偏绿），
       不是按码位随便分配一个色 —— 代价是每条颜色都要过一遍 canvas，所以有缓存。

       图标有两类，来源不同：
         内置图标 —— ial 里存的是 emoji 的 UTF-32 码位（如 1f389），按字符画上去就行；
         自定义图标 —— ial 里存的是 data/emojis 下的相对路径，同源加载图片再画。
       两类画完后取色逻辑一样。 */
    async _sampleIconColor(icon) {
      const SIZE = 32;
      const canvas = document.createElement("canvas");
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "";

      const pick = () => {
        /* 读像素理论上不会被跨域挡住（emoji 是画的字、图片走同源 /emojis），
           但一旦抛出来就会把整个方法带崩，所以两条分支统一在这里兜住 ——
           约定是这个方法只返回颜色串或空串，不往外抛。 */
        try {
          return this._dominantColor(ctx.getImageData(0, 0, SIZE, SIZE).data);
        } catch (e) {
          return "";
        }
      };

      if (/^[0-9a-f]{1,8}$/i.test(icon)) {
        /* 内置 emoji。**等「这个字符能用这个字体画」**才有意义。
           之前用的 `document.fonts.ready` 解决得太快 —— 页面没主动声明任何字体
           时它会立刻 resolve，Chromium 还没把彩色 emoji 位图准备好就开始画了，
           结果是退化的线稿，drawImage/getImageData 拿到的就是一片灰红色描边。
           改成 `document.fonts.load(font, text)` 才是「等这个字符真的能画」的标准做法。 */
        if (document.fonts && document.fonts.load) {
          const ch = String.fromCodePoint(parseInt(icon, 16));
          const families = [
            '"Apple Color Emoji"',
            '"Segoe UI Emoji"',
            '"Noto Color Emoji"',
          ];
          for (const f of families) {
            try {
              await document.fonts.load(`${SIZE - 6}px ${f}`, ch);
            } catch (e) {
              /* load() 不支持的字族会抛，跳过 */
            }
          }
          /* ready() 作为最后一道保险 —— 它会在所有已声明字体就绪时 resolve */
          if (document.fonts.ready) {
            try {
              await document.fonts.ready;
            } catch (e) {
              /* 取不到色会被下面兜住 */
            }
          }
        }
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        /* 字族按平台从大到小列一遍，思源桌面端必然命中其中之一 */
        ctx.font = `${SIZE - 6}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
        ctx.fillText(String.fromCodePoint(parseInt(icon, 16)), SIZE / 2, SIZE / 2 + 1);
        return pick();
      }

      /* 自定义图标：/emojis/<path> 与内核同源，画进 canvas 后取像素不会被标记为污染 */
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            ctx.drawImage(img, 0, 0, SIZE, SIZE);
            resolve(pick());
          } catch (e) {
            resolve("");
          }
        };
        img.onerror = () => resolve("");
        img.src = `/emojis/${icon}`;
      });
    }

    /* 从像素里挑一个代表色。
       **不再给灰色像素基础权重了** —— 旧版本用 `0.15 + sat` 给灰色保底 15% 的权重，
       后果是 emoji 的深色描边/抗锯齿边缘（近黑近红）大量参与平均，把结果
       硬拽成灰红色 —— 看上去所有图标的颜色都差不多。改成纯饱和度加权
       （灰色像素权重 = 0，直接被排除），让真正着色的核心像素说了算。

       同时把 alpha 门槛从 128 抬到 200 —— 抗锯齿边缘是接近透明的
       偏灰颜色，把它们都丢进加权会把整体拉灰。 */
    _dominantColor(data) {
      let r = 0;
      let g = 0;
      let b = 0;
      let w = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 200) continue;
        const cr = data[i];
        const cg = data[i + 1];
        const cb = data[i + 2];
        const max = Math.max(cr, cg, cb);
        const min = Math.min(cr, cg, cb);
        const sat = max === 0 ? 0 : (max - min) / max;
        if (sat < 0.08) continue;   // 近灰色的像素（被抗锯齿污染）直接跳过
        const weight = sat;
        r += cr * weight;
        g += cg * weight;
        b += cb * weight;
        w += weight;
      }
      if (!w) return "";
      return this._iconColorFromRgb(Math.round(r / w), Math.round(g / w), Math.round(b / w));
    }

    /* 采样出来的 RGB → 与类型色同一套规则的颜色串：
       转 HSL 后按主题钳制亮度（浅色主题压到 39 以内），保证在日历的浅底上也读得清。
       这里不额外提饱和度 —— 图标本身是灰的，就让它灰着，别硬编一个色出来。 */
    _iconColorFromRgb(r, g, b) {
      const hex = `#${[r, g, b]
        .map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0"))
        .join("")}`;
      const hsl = this._hexToHsl(hex);
      if (!hsl) return hex;
      const maxL = this._themeMode() === "dark" ? 60 : 39;
      if (hsl[2] > maxL) hsl[2] = maxL;
      return `hsl(${hsl[0]}, ${hsl[1]}%, ${hsl[2]}%)`;
    }

    /* 按当前数据源把日历要用的数据准备好。
       1 秒内重复渲染（init 与 render 可能连着触发）直接复用，不重复请求。 */
    async _ensureCalendarData() {
      const fresh = (t) => t && Date.now() - t <= 1000;
      if (this._calSource() === "docs") {
        if (this._calDocsCache && fresh(this._calDocsCacheTime)) return;
        this._calDocsCache = await this._queryCalendarDocs();
        this._calDocsCacheTime = Date.now();
        return;
      }
      if (this._lifelogDockCache && fresh(this._lifelogDockCacheTime)) return;
      try {
        this._lifelogDockCache = await this._queryLifeLogDockRecords();
        this._lifelogDockCacheTime = Date.now();
      } catch (e) {
        console.warn(`${NAME}：日历数据加载失败`, e);
      }
    }

    /* 渲染日历标签页内容；container 由思源注入（tab 的 element） */
    async _renderCalendarTab(container) {
      if (!container) return;
      container.classList.add("fn__flex-1", "north-timetrail-caltab");
      /* 「内容颜色」开关落在容器类上：有这一类才走类型色配色，没有就是正文色原样。
         用 toggle（不是 add）是为了关掉开关后能还原 —— 这里每次重绘都会跑一遍。 */
      container.classList.toggle("north-caltab--type-color", this._calTextColor());
      /* 复用 Dock 那套自绘气泡：条目上带 data-tip，悬停显示完整记录行。
         气泡是全局单例，两个容器分别绑定、互不干扰（容器上各自有守卫）。 */
      this._bindDockTooltip(container);
      await this._ensureCalendarData();
      if (!(this._calTabAnchor instanceof Date)) this._calTabAnchor = new Date();
      this._paintCalendarTab(container);
    }

    /* 设置里换了数据源之后，把已经打开的日历标签页重绘一遍。
       日历在主区域（不在 Dock 里），所以按容器类名直接从文档里找。 */
    _refreshCalendarTabs() {
      document.querySelectorAll(".north-timetrail-caltab").forEach((el) => {
        this._renderCalendarTab(el).catch((e) =>
          console.warn(`${NAME}：刷新日历标签页失败`, e)
        );
      });
    }

    /* —— 视图显示开关（设置里「视图显示」那排芯片）——
       data.calTabViews 只记「显式关掉」的视图；没记过的一律按显示算 ——
       新段位、老用户、写坏的数据都自然落到「显示」这个默认上。 */
    _calViewOn(key) {
      /* 已经退役的段位（如合并前的 stats）一律当作「关着」——
         老存档里留着的 calTabViews.stats 因此自然失效，
         正在看它、或程序化跳过去，都会由 _calPickView() 兜底落到可用段位 */
      if (CAL_TAB_VIEWS.indexOf(key) < 0) return false;
      const m = this.data && this.data.calTabViews;
      return !(m && typeof m === "object" && m[key] === false);
    }

    /* 顶栏实际要渲染的段位清单（按 CAL_TAB_VIEWS 的顺序）。
       一个不剩时兜底回月历：顶栏至少留一个能点的段位。 */
    _calVisibleViews() {
      const on = CAL_TAB_VIEWS.filter((k) => this._calViewOn(k));
      return on.length ? on : ["month"];
    }

    /* 想去 key 视图但它被藏起来了：退到第一个开着的视图。
       统计柱子 / 习惯格子点了要跳日视图 —— 日视图藏起来时落到月历，
       而不是把用户明确不要看的视图硬塞回去。 */
    _calPickView(key) {
      if (this._calViewOn(key)) return key;
      return this._calVisibleViews()[0] || "month";
    }

    /* 重绘日历标签页（初次进入 / 切视图 / 回到今天 / 翻页后调用，不重新拉数据）。
       月视图用连续滚动：一次渲染「上月 / 本月 / 下月」三块，垂直堆叠进一个
       **原生滚动容器** —— 滚轮只是滚容器，内容真正跟手，能停在半个月的位置。
       滚动停下后由 _settleCalendarScroll() 把锚点对齐到停住的那一月并重建；
       重建后仍是同一窗口、同一屏内容，视觉上无缝，所以能一直滚下去。
       周视图是一次成型的静态网格，没有这套滑动窗口。 */
    _paintCalendarTab(container) {
      if (!container) return;
      this._bindCalendarTab(container);

      /* 当前视图被「视图显示」设置藏起来了：退回第一个还开着的段位。
         设置里关掉正看着的视图、程序化跳转目标视图被藏，都靠这一处兜底，
         后面 seg 渲染与高亮就不用各自操心了。 */
      if (!this._calViewOn(this._calTabView)) {
        this._calTabView = this._calPickView(this._calTabView);
      }

      const anchor =
        this._calTabAnchor instanceof Date ? this._calTabAnchor : new Date();
      const ws = this._calWeekStart();
      const names = this._calWeekNames(ws);
      const todayKey = this._calKey(new Date());
      const byDate = this._calTabRecordsByDate();
      const view = this._calTabView;
      /* 时间轴视图 = 周 / 三日 / 日，三者共用同一套结构与尺寸，只有列数不同 */
      const isTimeline = view === "week" || view === "three" || view === "day";
      /* 表格视图：当月记录按日分组排成一张表（列＝时间/类型/内容/时长） */
      const isTable = view === "table";
      /* 图谱视图：当月记录按「类型分组 → 类型 → 记录」展开成思维导图。
         与月历共用月份锚点，翻页翻的是月 —— 它回答的就是「这个月」。 */
      const isMap = view === "map";
      /* 习惯视图：挑中的类型一个一张卡 + 一整年的格子（数据用全量记录） */
      const isHabit = view === "habit";
      /* 工作台视图：合并后唯一的「总览」段位，从上往下三组 ——
         今天（今日进度）/ 习惯（完成热力 + 打卡点阵）/ 记录统计（原先「统计」
         段位那一整套），末尾接类型时间轴与指标走势。
         数据口径全部沿用习惯 / 指标 / 记录已有的，不在这里另算一套。 */
      const isBoard = view === "board";
      /* 指标视图：指标（从记录内容里抽出来的数值）一张卡一条线。
         它另有一排「查看范围」段位（近 30/90 天…），但顶栏那组**不隐藏**：
           翻页 / 今天 —— 平移指标窗口（锚点就是窗口右端，见 _metricWindow）；
           类型筛选   —— 只统计选中类型的记录。
         两者都在这一屏里真管用，藏起来反而像坏了。 */
      const isMetric = view === "metric";
      /* 「记录统计」那套区块的周期状态：首次进入给默认值（按年，标题即「N 年」），
         与 Dock 统计互不干扰。合并后由工作台承载，所以跟着 isBoard 初始化。
         工作台那段滚动的一年（_boardWindow）也锚在同一个锚点上 ——
         一屏里只该有一个周期，否则按了翻页会有区块没跟着动。 */
      if (isBoard) {
        if (!this._calTabStatsPeriod) this._calTabStatsPeriod = "year";
        if (!(this._calTabStatsAnchor instanceof Date)) {
          this._calTabStatsAnchor = new Date();
        }
      }

      /* 段位高亮直接由状态生成，不用事后补 class —— 重绘后不会丢 */
      const seg = (key, text) =>
        `<button class="${
          view === key ? "active" : ""
        }" data-caltab-view="${key}">${text}</button>`;

      /* 月视图看的是「月视图停在的月份」，时间轴视图看的是焦点日 —— 两个状态分开存，
         所以月视图滚动不会把周 / 三日 / 日的定位带偏（反过来也一样）。 */
      const monthAnchor = this._calMonthAnchor();

      /* 标题：月视图给年月，时间轴视图给这一段的起止日期，统计视图给周期起止，
         表格视图给「年月 · N 条记录」（当月一共多少条，扫一眼就有数） */
      let title = `${monthAnchor.getFullYear()}年${monthAnchor.getMonth() + 1}月`;
      /* 表格的身体先算：标题里的条数就是它数出来的，算两次容易两边不一致 */
      const table = isTable
        ? this._buildCalendarTableHtml(byDate, monthAnchor)
        : null;
      if (isTable) {
        title = `${monthAnchor.getFullYear()}年${
          monthAnchor.getMonth() + 1
        }月 · ${table.count} ${this._calUnit()}`;
      }
      /* 习惯视图的周期状态：日 / 周 / 月 / 年 / 范围（默认年，与旧版行为一致）。
         锚点独立于月 / 时间轴 / 统计那几个存，翻页翻的是当前周期；
         旧版只存年份（_calTabHabitYear），现在统一由锚点推年份。 */
      if (isHabit) {
        if (!this._calTabHabitPeriod) this._calTabHabitPeriod = "year";
        if (!(this._calTabHabitAnchor instanceof Date)) {
          this._calTabHabitAnchor = new Date();
        }
      }
      const habitYear = isHabit
        ? this._calTabHabitAnchor.getFullYear()
        : 0;
      if (isHabit) {
        const n = this._habitTypes().length;
        const suffix = n ? ` · ${n} 个习惯` : " · 习惯";
        const hp = this._calTabHabitPeriod || "year";
        const ha = this._calTabHabitAnchor;
        if (hp === "day") {
          title = `${ha.getFullYear()}年${ha.getMonth() + 1}月${ha.getDate()}日${suffix}`;
        } else if (hp === "week") {
          const w0 = this._calTabWeekStartDate(ha);
          const w1 = new Date(w0);
          w1.setDate(w0.getDate() + 6);
          title = `${w0.getMonth() + 1}月${w0.getDate()}日 ~ ${w1.getMonth() + 1}月${w1.getDate()}日${suffix}`;
        } else if (hp === "month") {
          title = `${ha.getFullYear()}年${ha.getMonth() + 1}月${suffix}`;
        } else if (hp === "range") {
          title = `${this._habitRangeWindow().label}${suffix}`;
        } else {
          title = `${ha.getFullYear()}年${suffix}`;
        }
      }

      /* 月视图才需要算三个月的格子（126 格，每格都要算农历 / 节气），
         时间轴视图下这活儿纯属白干，所以放进分支里 */
      let body = "";
      if (isMetric) {
        body = this._buildCalendarMetricHtml();
        /* 标题与习惯视图同一个写法：先给这一段日期，再给「N 个指标」
           （表格视图是「年月 · N 条记录」，同一套节奏）。 */
        const win = this._metricWindow(this._metricRecords());
        const n = this._metrics().length;
        title = `${this._metricRangeLabel(win.from, win.to)} · ${
          n ? `${n} 个指标` : "指标"
        }`;
      } else if (isTable) {
        body = table.html;
      } else if (isMap) {
        body = this._buildCalendarMapHtml();
        const n = this._calMapRecords().length;
        title = `${monthAnchor.getFullYear()}年${
          monthAnchor.getMonth() + 1
        }月 · ${n} ${this._calUnit()}`;
      } else if (isBoard) {
        /* 工作台：一屏总览。数据全走习惯 / 指标 / 记录已有的口径，
           「看哪一段」由 _calTabStatsPeriod + _calTabStatsAnchor 统一决定
           （顶栏翻页挪锚点，与合并前的统计视图同一套）。
           标题用这一套周期的标签（「2026 年」）—— 页面上记录统计占了大半，
           而且它就是顶栏翻页的步长；工作台那段滚动的一年也锚在同一个锚点上，
           不再出现「标题写一段、翻页挪另一段」的两套语义。 */
        body = this._buildHabitBoardHtml();
        title = `${this._computeLifeLogDockPeriod(
          this._calTabStatsPeriod,
          this._calTabStatsAnchor
        ).label} · 工作台`;
      } else if (isHabit) {
        body = this._buildCalendarHabitHtml(habitYear);
      } else if (isTimeline) {
        const days = this._calTimelineDays(anchor, view);
        title = this._calRangeTitle(days[0], days.length);
        body = this._buildCalendarTimelineHtml(days, byDate, todayKey);
      } else {
        const year = monthAnchor.getFullYear();
        const month = monthAnchor.getMonth();
        const months = [-1, 0, 1]
          .map((off) => {
            const m = new Date(year, month + off, 1);
            return `<div class="north-caltab-month" data-month-offset="${off}">${this._buildCalendarMonthHtml(
              m,
              byDate,
              todayKey,
              ws
            )}</div>`;
          })
          .join("");
        body = `<div class="north-caltab-week">${names
          .map((n) => `<span>${n}</span>`)
          .join("")}</div>
            <div class="north-caltab-scroll" id="northCaltabScroll">
                ${months}
            </div>`;
      }

      /* 翻页箭头的提示语要跟着视图走：周视图翻的是周，说「上个月」就串了 */
      const stepBack = this._calStepTip(view, "prev");
      const stepNext = this._calStepTip(view, "next");

      /* 类型筛选：候选取当前数据里出现过的类型，空筛选就是「全部类型」（默认）。
         面板的开关状态存在实例上，重绘后要恢复 —— 否则连着勾第二个就勾不上了。 */
      const typeFilterOn = this._calTabTypeFilter.size > 0;
      const typeMenuOpen = !!this._calTabTypeMenuOpen;
      /* 「只看任务」开关：只要真配了任务类型、且数据源是记录就出现。
         它是一层纯粹的**记录筛选**，而习惯 / 指标 / 工作台读的也都是记录，
         所以每个段位都该管用（早先只在日历类段位显示，切到习惯视图按钮就
         "消失"了 —— 那不是隐藏，是那一屏没接上这个开关）：
           · 习惯视图 —— 只留"本身就是任务类型"的那几张习惯卡；
           · 指标视图 —— 只从任务记录里取数值；
           · 工作台 —— 记录类区块走筛过的记录，习惯块只留任务类型的习惯。
         数据源是「文档」时不出现：文档既没有 done 属性，也没有可对的类型。 */
      const taskTypesOn =
        this._taskTypes().length > 0 && this._calSource() !== "docs";
      const taskOnlyOn = taskTypesOn && !!this._calTabTaskOnly;
      /* 「只看任务」开着但这一屏一条任务都没有：给一句指路的空态。
         否则整张月历是空的，看起来像数据丢了 / 插件坏了。
         习惯视图另有自己的一句（见 _buildCalendarHabitHtml 的空态分支），
         因为它的空是"没有任务类型的习惯"，而不是"没有任务记录"。 */
      /* 图谱自己有空态（还会区分「没记录」与「筛没了」），
         再叠一条「只看任务」的通用空态就重复了，所以把它排除在外。 */
      const gridView = !isBoard && !isHabit && !isMetric && !isMap;
      const taskEmptyHtml =
        gridView &&
        taskOnlyOn &&
        !Object.keys(byDate).some((k) => (byDate[k] || []).length)
          ? `<div class="north-caltab-taskempty">还没有任务记录。当前任务类型：${escapeHtml(
              this._taskTypes().join(" / ")
            )}　·　再点一次「任务」可看全部记录</div>`
          : "";
      const typeMenuHtml = [
        `<div class="north-caltab-typeopt${typeFilterOn ? "" : " on"}" data-cal-type="">` +
          `<span class="north-caltab-typedot north-caltab-typedot-all"></span><span>全部类型</span></div>`,
      ]
        .concat(
          this._calTabTypeOptions(isMetric ? this._metricRecords() : null).map(
            (o) =>
              `<div class="north-caltab-typeopt${
                this._calTabTypeFilter.has(o.name) ? " on" : ""
              }" data-cal-type="${escapeHtml(o.name)}">` +
              `<span class="north-caltab-typedot" style="background:${o.color}"></span>` +
              `<span>${escapeHtml(o.name)}</span></div>`
          )
        )
        .join("");

      /* 表格视图的工具行：搜索框 + 筛选按钮（面板）。只在这一段位渲染；
         搜索词 / 时间筛选 / 面板开合都存实例上，重绘后原样恢复。
         类型这组直接复用工具栏那份类型筛选（_calTabTypeFilter）——
         两处筛的是同一个东西，不该出现两套口径。 */
      let tableToolsHtml = "";
      if (isTable) {
        const q = this._calTabTableSearch || "";
        const timeF = this._calTabTableTimeFilter || "";
        const tableFilterOn = typeFilterOn || !!timeF || !!q.trim();
        const tableFilterOpen = !!this._calTabTableFilterOpen;
        const noun = this._calUnit().slice(1);
        const typeChips = this._calTabTypeOptions()
          .map(
            (o) =>
              `<button class="north-caltab-filterchip${
                this._calTabTypeFilter.has(o.name) ? " on" : ""
              }" data-caltab-tfilter="${escapeHtml(o.name)}">` +
              `<span class="north-caltab-typedot" style="background:${o.color}"></span>` +
              `${escapeHtml(o.name)}</button>`
          )
          .join("");
        const timeChips = [
          ["", "全部"],
          ["today", "今日"],
          ["week", "本周"],
          ["month", "本月"],
        ]
          .map(
            ([v, label]) =>
              `<button class="north-caltab-filterchip${
                timeF === v ? " on" : ""
              }" data-caltab-tftime="${v}">${label}</button>`
          )
          .join("");
        tableToolsHtml = `
            <div class="north-caltab-table-tools">
                <div class="north-caltab-search">
                    <svg class="north-caltab-search-icon" viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#iconSearch"></use></svg>
                    <input class="north-caltab-search-input" type="text" placeholder="搜索${escapeHtml(
                      noun
                    )}" value="${escapeHtml(q)}" data-caltab-search />
                    ${
                      q
                        ? `<button class="north-caltab-search-clear" data-caltab-search-clear data-tip="清空搜索"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="10" height="10"><path d="M6 6l12 12M18 6L6 18"></path></svg></button>`
                        : ""
                    }
                </div>
                <div class="north-caltab-table-filter">
                    <button class="north-caltab-filterbtn${
                      tableFilterOn || tableFilterOpen ? " active" : ""
                    }" data-caltab-tablefilter data-tip="筛选">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconAlignCenter"></use></svg>
                    </button>
                    <div class="north-caltab-filtermenu${
                      tableFilterOpen ? " open" : ""
                    }">
                        <div class="north-caltab-filterhead">
                            <span class="north-caltab-filterhead-title">筛选${escapeHtml(
                              noun
                            )}</span>
                            <button class="north-caltab-filterclear" data-caltab-filter-clear>清除</button>
                        </div>
                        <div class="north-caltab-filtergroup">
                            <span class="north-caltab-filterlabel">类型</span>
                            <div class="north-caltab-filterchips">${typeChips}</div>
                        </div>
                        <div class="north-caltab-filtergroup">
                            <span class="north-caltab-filterlabel">时间</span>
                            <div class="north-caltab-filterchips">${timeChips}</div>
                        </div>
                    </div>
                </div>
            </div>`;
      }

      container.innerHTML = `
            <div class="north-caltab-bar">
                <span class="north-caltab-title">${title}</span>
                <div class="north-caltab-segments">
                    ${this._calVisibleViews()
                      .map((k) => seg(k, CAL_TAB_VIEW_LABELS[k] || k))
                      .join("")}
                </div>
                <div class="north-caltab-types">
                    ${
                      taskTypesOn
                        ? `<button class="north-caltab-typebtn north-caltab-taskbtn${
                            taskOnlyOn ? " active" : ""
                          }" data-caltab-act="taskonly" data-tip="${
                            taskOnlyOn ? "只看任务（点一下看全部）" : "只看任务"
                          }"><span>任务</span></button>`
                        : ""
                    }
                    <button class="north-caltab-typebtn${
                      typeFilterOn || typeMenuOpen ? " active" : ""
                    }" data-caltab-act="types" data-tip="按类型筛选">${escapeHtml(
                        this._calTabFilterLabel()
                      )}</button>
                    <div class="north-caltab-typemenu${typeMenuOpen ? " open" : ""}">${typeMenuHtml}</div>
                </div>
                <div class="north-caltab-navgroup">
                    <button class="north-caltab-navbtn" data-caltab-act="prev" data-tip="${stepBack}">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconLeft"></use></svg>
                    </button>
                    <button class="north-caltab-today-btn" data-caltab-act="today">今天</button>
                    <button class="north-caltab-navbtn" data-caltab-act="next" data-tip="${stepNext}">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use xlink:href="#iconRight"></use></svg>
                    </button>
                </div>
                <div class="north-caltab-tools">
                    <button class="north-caltab-tool" data-caltab-act="refresh" data-tip="刷新">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><use xlink:href="#iconRefresh"></use></svg>
                    </button>
                    <button class="north-caltab-tool" data-caltab-act="settings" data-tip="设置">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><use xlink:href="#iconSettings"></use></svg>
                    </button>
                </div>
            </div>
            ${tableToolsHtml}
            ${taskEmptyHtml}
            ${body}
            <div class="north-caltab-modal" id="northCaltabModal" style="display:none">
                <div class="north-caltab-modal-bg"></div>
                <div class="north-caltab-modal-card">
                    <div class="north-caltab-modal-head">
                        <span class="north-caltab-modal-title"></span>
                        <button class="north-caltab-modal-close" type="button">✕</button>
                    </div>
                    <div class="north-caltab-modal-list"></div>
                </div>
            </div>
            <div class="north-caltab-edit" id="northCaltabEdit" style="display:none">
                <div class="north-caltab-modal-bg"></div>
                <div class="north-caltab-modal-card">
                    <div class="north-caltab-modal-head">
                        <span class="north-caltab-modal-title">修改记录</span>
                        <button class="north-caltab-modal-close" type="button" data-cal-edit-close>✕</button>
                    </div>
                    <div class="north-caltab-edit-form">
                        <label class="north-caltab-edit-row"><span>时间</span><input class="north-caltab-edit-input" data-cal-edit="time" placeholder="08:30"></label>
                        <label class="north-caltab-edit-row"><span>类型</span><input class="north-caltab-edit-input" data-cal-edit="type" placeholder="工作"></label>
                        <label class="north-caltab-edit-row north-caltab-edit-row-textarea"><span>内容</span><textarea class="north-caltab-edit-input" data-cal-edit="content" rows="3" wrap="soft" placeholder="写周报"></textarea></label>
                    </div>
                    <div class="north-caltab-edit-actions">
                        <button class="north-caltab-edit-btn" type="button" data-cal-edit-close>取消</button>
                        <button class="north-caltab-edit-btn primary" type="button" data-cal-edit-save>保存</button>
                    </div>
                </div>
            </div>
        `;

      /* 回顾正文默认三行，插进 DOM 后才能量出哪几条真的被截断，
         据此决定要不要露出「展开全文」（后台标签页量不到，按字数兜底）。 */
      this._syncReviewOverflow(container);
      /* 指标段位：整屏已经插好，按每张卡的真实宽度逐张成图（原因见 _fitMetricCharts） */
      if (isMetric) this._fitMetricCharts(container);
      /* 习惯工作台：折线同样要等插进 DOM、量到真实宽度之后再成图 */
      if (isBoard) this._fitBoardCharts(container);

      /* 时间轴视图：进来先滚到早上 7 点 —— 活动基本都在白天，从 00:00 起
         要往下滚很久才看得到东西。表头在滚动容器之外，不会跟着滚走。
         7 点的像素位置要过一遍弹性小时布局：前面有小时被撑高时，
         7 点不在 7*40px 处。
         若这次重绘是 Ctrl+滚轮 触发的（_calTabWvScrollAnchor 有值），
         就把缩放前光标下那一分钟按回原来的屏幕位置，缩放以光标为中心。 */
      if (isTimeline) {
        const wv = container.querySelector("#northCaltabWeekBody");
        const root = container.querySelector(".north-caltab-weekview");
        const anchor = this._calTabWvScrollAnchor;
        this._calTabWvScrollAnchor = null;
        if (wv) {
          if (anchor) {
            wv.scrollTop =
              (this._calTabWvLayout
                ? this._calTabWvLayout.yOf(anchor.min)
                : WEEK_INITIAL_HOUR * this._tlBaseH()) - anchor.offset;
          } else {
            wv.scrollTop = this._calTabWvLayout
              ? this._calTabWvLayout.yOf(WEEK_INITIAL_HOUR * 60)
              : WEEK_INITIAL_HOUR * this._tlBaseH();
          }
        }
        /* Ctrl+滚轮 缩放每小时高度。整棵树每次重绘都被 innerHTML 换掉，
           所以监听直接绑在新节点上 —— 天然不会重复绑定、也不会留悬挂监听。
           捕获阶段 + passive:false 的原因见 _onCalTabWheel。 */
        if (root) {
          root.addEventListener(
            "wheel",
            (e) => this._onCalTabWheel(e, container),
            { passive: false, capture: true }
          );
        }
        return;
      }

      /* 图谱自定义筛选的关键词输入：重绘后把焦点与光标还给输入框。 */
      if (isMap && this._calTabMapKwFocus) {
        this._calTabMapKwFocus = false;
        const kwInput = container.querySelector("[data-caltab-map-custom-kw]");
        if (kwInput) {
          kwInput.focus();
          const kwLen = (kwInput.value || "").length;
          try {
            kwInput.setSelectionRange(kwLen, kwLen);
          } catch (e) {}
        }
      }

      /* 表格视图：搜索输入触发的重绘，要把焦点和光标还给输入框 ——
         否则打一个字就失焦，没法连续输入。标记只对该次重绘生效，
         点筛选 chips 之类的重绘不会来抢焦点。 */
      if (isTable && this._calTabSearchFocus) {
        this._calTabSearchFocus = false;
        const searchInput = container.querySelector("[data-caltab-search]");
        if (searchInput) {
          searchInput.focus();
          const len = (searchInput.value || "").length;
          try {
            searchInput.setSelectionRange(len, len);
          } catch (e) {}
        }
      }

      /* 月视图：初始停在中间那一屏（本月）—— 三块等高，所以下标 1 就是本月。
         滚动监听挂在滚动容器上：它每次重绘都是新节点，因此用节点自身做守卫。 */
      const scroll = container.querySelector("#northCaltabScroll");
      if (!scroll) return;
      this._alignCalendarToCurrentMonth(scroll);
      if (!scroll._caltabScrollBound) {
        scroll._caltabScrollBound = true;
        let timer = null;
        scroll.addEventListener("scroll", () => {
          /* 对齐时由我们自己改的 scrollTop 也会派发 scroll 事件 —— 忽略掉，
             否则会二次滑动，在两个月份之间来回跳 */
          if (this._caltabSettling) return;
          /* 滚动过程中什么都不做，保证跟手；停住后再跨月对齐 */
          clearTimeout(timer);
          timer = setTimeout(() => this._settleCalendarScroll(container), 160);
        });
      }
    }

    /* 把月视图的滚动位置对齐到中间那一屏（本月）—— 三块等高，所以下标 1 就是本月。
       首次渲染时标签页可能刚插进 DOM、甚至还在后台（display: none），容器高度是 0，
       这时候设 scrollTop 是不生效的，页面会停在第一屏（上月）——
       表现就是「标题写着本月、网格却是上月」，点一次「今天」才恢复。
       所以这里做三层：能对齐立刻对齐，不能则等一帧，再不行等容器真的有了高度
       （标签页从后台切到前台时 ResizeObserver 会响）。
       每次重绘拿到的都是新的滚动容器，标记自然重置，所以重绘后都会重新对齐一次。
       返回 true 表示已经对齐。 */
    _alignCalendarToCurrentMonth(scroll, retried) {
      if (!scroll || scroll._caltabAligned) return true;
      const h = scroll.clientHeight;
      if (h > 0) {
        scroll.scrollTop = h;
        scroll._caltabAligned = true;
        return true;
      }
      /* 还没布局完：等一帧再试一次（只重试一次，避免空转） */
      if (!retried && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (scroll.isConnected !== false) this._alignCalendarToCurrentMonth(scroll, true);
        });
      }
      /* 标签页在后台创建时等一帧也拿不到高度，等它可见（尺寸变化）再补 */
      if (typeof ResizeObserver === "function" && !scroll._caltabResizeBound) {
        scroll._caltabResizeBound = true;
        const ro = new ResizeObserver(() => {
          if (this._alignCalendarToCurrentMonth(scroll, true)) ro.disconnect();
        });
        ro.observe(scroll);
      }
      return false;
    }

    /* 渲染一个月的 42 格网格 */
    _buildCalendarMonthHtml(anchorDate, byDate, todayKey, ws) {
      const meta = this._calMonthGrid(anchorDate);
      let cells = "";
      meta.days.forEach((cell) => {
        const d = cell.date;
        const dKey = cell.key;
        const sub = cell.sub;
        const dayRecords = byDate[dKey] || [];
        const cls = ["north-caltab-day"];
        if (!cell.inMonth) cls.push("other-month");
        if (cell.weekend) cls.push("weekend");
        if (dKey === todayKey) cls.push("today");

        /* 只留内容，颜色靠一条短色条 + 极淡底表达（对齐参考图的胶囊样式）。
           一格里最多铺 5 条；还有剩余时把 +N 挂在最后一条的右侧同一行，
           不让它单独占一行 —— 那等于白白吃掉一格的高度。点 +N 看全部。 */
        const MAX_ITEMS = 5;
        const shown = dayRecords.slice(0, MAX_ITEMS);
        const rest = dayRecords.length - shown.length;
        const items = shown
          .map((r, idx) => {
            const c = this._calRecordColor(r);
            const isTask = this._isTaskRecord(r);
            const done = !!(r && r.done);
            /* 格子里只放内容，完整的一行「时间 类型：内容 (图标)」挂到 data-tip，
               悬停时用自绘气泡显示。 */
            const full = `${r.time || ""} ${r.type || ""}：${this._brToSpace(r.content)}${
              this._iconHint(r) ? ` (${this._iconHint(r)})` : ""
            }`.trim();
            /* 任务卡：左侧圆角方框 + 标题，底色跟类型色融合（滴答清单那种观感）。
               刻意**不放**跳转箭头：格里一行只有 12px 高，右侧再挂个图标
               会把标题挤短一截，而且那枚灰箭头看着像个外链按钮，
               不像「日程块」的一部分。点整条照样跳转，功能一点没少。
               方框是**可点的**（data-caltab-taskdone 带块 id）：
               点它只切完成状态、不跳文档 —— 见 _bindCalendarTab 里那条分支。 */
            const chip = `<div class="north-caltab-item${
              isTask ? " is-task" : ""
            }${done ? " is-done" : ""}"${
              c ? ` style="--tt-c:${c}"` : ""
            } data-cal-id="${escapeHtml(
              r.id || ""
            )}" data-tip="${escapeHtml(full)}">${
              isTask
                ? `<button class="north-caltab-taskbox" type="button" data-caltab-taskdone="${escapeHtml(
                    r.id || ""
                  )}" data-done="${done ? "1" : ""}" aria-pressed="${
                    done ? "true" : "false"
                  }" data-tip="${done ? "标记为未完成" : "标记为完成"}">${this._taskCheckSvg(
                    "north-caltab-taskicon",
                    16,
                    true,
                    done
                  )}</button>`
                : ""
            }<span class="north-caltab-itemtext">${escapeHtml(
              r.content || ""
            )}</span>${done ? this._taskDoneBadge() : ""}</div>`;
            if (idx === shown.length - 1 && rest > 0) {
              return `<div class="north-caltab-lastrow">${chip}<span class="north-caltab-more" data-tip="查看当天全部 ${dayRecords.length} ${this._calUnit()}">+${rest}</span></div>`;
            }
            return chip;
          })
          .join("");

        cells += `<div class="${cls.join(" ")}" data-date="${dKey}" data-caltab-day>
                    <div class="north-caltab-head">
                        <span class="north-caltab-num">${d.getDate()}</span>
                        <span class="north-caltab-sub${sub.kind ? " kind-" + sub.kind : ""}">${escapeHtml(sub.text)}</span>
                    </div>
                    <div class="north-caltab-items">${items}</div>
                </div>`;
      });
      return `<div class="north-caltab-grid">${cells}</div>`;
    }

    /* 滚动停住后把月份窗口对齐到停留的那一月（纯滑动窗口，不做吸附）。

       两个要点，缺一个就会「月份之间来回跳」：
       1. 步长用**月块的实测高度**，不是容器的 clientHeight —— 两者理论相等，
          但 height:100% 在 flex 容器里的解析不够确定，差一点就永远对不齐、反复滑动。
       2. 改 scrollTop 会再次派发 scroll 事件，所以用 _caltabSettling 把自触发的
          滚动忽略掉，杜绝二次滑动，并在下一帧才解锁。

       注：一度加过「松手吸附到整行」，实机用下来不如纯自由滚动自然，已撤掉。
       停在中间那一月时**完全不动**，滚到哪儿就是哪儿。 */
    _settleCalendarScroll(container) {
      const scroll = container.querySelector("#northCaltabScroll");
      if (!scroll) return;
      const months = scroll.querySelectorAll(".north-caltab-month");
      if (months.length !== 3) {
        /* 结构不对（理论上不会）时退回整体重绘，保证功能可用 */
        this._paintCalendarTab(container);
        return;
      }
      const h = months[0].offsetHeight || scroll.clientHeight;
      if (h <= 0) return;
      const idx = Math.round(scroll.scrollTop / h);
      if (idx === 1) return; /* 还在中间那一月：什么都不做，保留用户的滚动位置 */

      const step = idx <= 0 ? -1 : 1;
      /* 只挪**月视图自己的**月份状态，绝不碰 _calTabAnchor（焦点日）——
         在月视图里滚动是「翻看」，不该把周 / 三日 / 日视图的定位一起带走。
         踩过：滚完月视图再点「周」，显示的不是本周，因为锚点被顺手改成了别的月份的 1 号。 */
      const base = this._calMonthAnchor();
      const nextAnchor = new Date(base.getFullYear(), base.getMonth() + step, 1);
      this._calTabMonth = nextAnchor;

      const ws = this._calWeekStart();
      const todayKey = this._calKey(new Date());
      const byDate = this._calTabRecordsByDate();
      const buildMonth = (off) => {
        const m = new Date(
          nextAnchor.getFullYear(),
          nextAnchor.getMonth() + off,
          1
        );
        const el = document.createElement("div");
        el.className = "north-caltab-month";
        el.dataset.monthOffset = String(off);
        el.innerHTML = this._buildCalendarMonthHtml(m, byDate, todayKey, ws);
        return el;
      };

      /* 记住停在这一月之内的偏移（可能不足一屏），对齐后原样保留，视觉才连续 */
      const offsetInMonth = scroll.scrollTop - idx * h;

      /* 新窗口仍然是 [锚点-1][锚点][锚点+1]，而 nextAnchor 已经挪过一个月，
         所以补进来的那一块相对 nextAnchor 只差一格 —— 这里曾经误写成 ±2，
         导致每滚一次窗口就整体错一个月（标题与内容对不上），务必保持 ±1。 */
      if (step > 0) {
        /* 往下翻：砍掉最上面的「上月」，末尾补新的「下月」 */
        months[0].remove();
        scroll.appendChild(buildMonth(1));
      } else {
        /* 往上翻：砍掉最下面的「下月」，最前面补新的「上月」 */
        months[2].remove();
        scroll.insertBefore(buildMonth(-1), scroll.firstChild);
      }

      this._caltabSettling = true;
      this._updateCalendarTitle(container, nextAnchor);
      /* 新窗口里原来那一月落在中间块：目标 = 一个月高 + 该月内偏移 */
      scroll.scrollTop = h + offsetInMonth;
      const unlock = () => {
        this._caltabSettling = false;
      };
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(unlock);
      else setTimeout(unlock, 16);
    }

    /* 滑动窗口时只更新工具栏上的年月（其余 DOM 不动） */
    _updateCalendarTitle(container, anchor) {
      const el = container.querySelector(".north-caltab-title");
      if (el) el.textContent = `${anchor.getFullYear()}年${anchor.getMonth() + 1}月`;
    }

    /* 绑定日历标签页交互：段位切视图、翻页 / 回到今天、点条目跳转、点 +N 弹当天列表。
       监听挂在容器本身，重绘 innerHTML 后无需重新绑定。 */
    _bindCalendarTab(container) {
      if (!container || container._caltabBound) return;
      container._caltabBound = true;
      /* 表格视图的搜索框：输入即过滤。重绘整页后由 _paintCalendarTab
         把焦点还给输入框（见 _calTabSearchFocus），这里只做防抖。
         输入法组词（isComposing）期间绝不重绘 —— 重绘会换掉输入框，
         把正在打的拼音直接打断；等 compositionend 再统一过滤。 */
      if (!container._caltabSearchInputBound) {
        container._caltabSearchInputBound = true;
        const applySearch = (value) => {
          this._calTabTableSearch = value || "";
          this._calTabSearchFocus = true;
          clearTimeout(this._calTabSearchTimer);
          this._calTabSearchTimer = setTimeout(() => {
            if (container.isConnected) this._paintCalendarTab(container);
          }, 160);
        };
        container.addEventListener("input", (e) => {
          const inp =
            e.target.closest && e.target.closest("[data-caltab-search]");
          if (!inp) return;
          this._calTabTableSearch = inp.value || "";
          if (e.isComposing) return;
          applySearch(inp.value);
        });
        container.addEventListener("compositionend", (e) => {
          const inp =
            e.target.closest && e.target.closest("[data-caltab-search]");
          if (!inp) return;
          applySearch(inp.value);
        });
      }
      /* 图谱自定义筛选的关键词输入：与表格搜索同款防抖。
         输入法组词期间不重绘，组词结束再统一过滤；重绘后由
         _paintCalendarTab 按 _calTabMapKwFocus 把焦点还给这个输入框。 */
      if (!container._caltabMapKwBound) {
        container._caltabMapKwBound = true;
        const applyMapKw = (value) => {
          this._calMapCustom().kw = value || "";
          this._calTabMapKwFocus = true;
          if (this._calTabMapKwTimer) clearTimeout(this._calTabMapKwTimer);
          this._calTabMapKwTimer = setTimeout(() => {
            this._calTabMapKwTimer = null;
            if (!container.isConnected) return;
            if (this._calTabView !== "map") {
              this._calTabMapKwFocus = false;
              return;
            }
            this._calMapRevealLatestDay();
            this._paintCalendarTab(container);
          }, 180);
        };
        container.addEventListener("input", (e) => {
          const inp =
            e.target.closest &&
            e.target.closest("[data-caltab-map-custom-kw]");
          if (!inp) return;
          this._calMapCustom().kw = inp.value || "";
          if (e.isComposing) return;
          applyMapKw(inp.value);
        });
        container.addEventListener("compositionend", (e) => {
          const inp =
            e.target.closest &&
            e.target.closest("[data-caltab-map-custom-kw]");
          if (!inp) return;
          applyMapKw(inp.value);
        });
      }
      /* 点面板外收起表格筛选面板。挂文档级、只挂一份，卸载时摘掉。
         收起时按钮的高亮按「是否真的有筛选在生效」重算，而不是一律去掉。 */
      if (!this._calTabTableFilterDocClick) {
        this._calTabTableFilterDocClick = (e) => {
          if (!this._calTabTableFilterOpen) return;
          if (
            e.target &&
            e.target.closest &&
            e.target.closest(".north-caltab-table-filter")
          )
            return;
          this._calTabTableFilterOpen = false;
          document
            .querySelectorAll(".north-caltab-filtermenu.open")
            .forEach((m) => m.classList.remove("open"));
          const stillOn =
            this._calTabTypeFilter.size > 0 ||
            !!this._calTabTableTimeFilter ||
            !!(this._calTabTableSearch || "").trim();
          document.querySelectorAll(".north-caltab-filterbtn").forEach((b) => {
            b.classList.toggle("active", stillOn);
          });
        };
        document.addEventListener("click", this._calTabTableFilterDocClick);
      }
      /* 点面板外收起「范围」的自绘日历弹层。挂文档级、只挂一份，卸载时摘掉。 */
      if (!this._calTabRangeDocClick) {
        this._calTabRangeDocClick = (e) => {
          if (!this._calTabHabitRangePick) return;
          if (
            e.target &&
            e.target.closest &&
            e.target.closest(".north-caltab-habit-range")
          )
            return;
          this._calTabHabitRangePick = "";
          document
            .querySelectorAll(".north-caltab-habit-rcal.open")
            .forEach((m) => m.classList.remove("open"));
          document
            .querySelectorAll(".north-caltab-habit-rfield.open")
            .forEach((b) => b.classList.remove("open"));
        };
        document.addEventListener("click", this._calTabRangeDocClick);
      }
      /* 点面板外收起类型筛选面板。挂文档级、只挂一份，卸载时摘掉。
         有筛选时按钮保持高亮，所以收起时按筛选状态重算，而不是一律去掉。 */
      if (!this._calTabTypesDocClick) {
        this._calTabTypesDocClick = (e) => {
          if (!this._calTabTypeMenuOpen) return;
          if (e.target && e.target.closest && e.target.closest(".north-caltab-types")) return;
          this._calTabTypeMenuOpen = false;
          document
            .querySelectorAll(".north-caltab-typemenu.open")
            .forEach((m) => m.classList.remove("open"));
          document.querySelectorAll(".north-caltab-typebtn").forEach((b) => {
            /* 「任务」是独立开关，高亮由它自己的状态决定，不跟着类型筛选走 */
            if (b.classList.contains("north-caltab-taskbtn")) return;
            b.classList.toggle("active", this._calTabTypeFilter.size > 0);
          });
        };
        document.addEventListener("click", this._calTabTypesDocClick);
      }
      /* 点图谱筛选条外部收起日期 / 类型下拉；菜单项和按钮都在
         .north-caltab-map-filters 里，所以点它们不会被这里误关。 */
      if (!this._calTabMapMenuDocClick) {
        this._calTabMapMenuDocClick = (e) => {
          if (!this._calTabMapMenu) return;
          if (
            e.target &&
            e.target.closest &&
            e.target.closest(".north-caltab-map-filters")
          ) {
            return;
          }
          this._calTabMapMenu = "";
          this._calTabMapMonthPick = 0;
          document
            .querySelectorAll(".north-caltab-map-menu.open")
            .forEach((m) => m.classList.remove("open"));
          document
            .querySelectorAll(".north-caltab-map-dropbtn.open")
            .forEach((b) => {
              b.classList.remove("open");
              b.setAttribute("aria-expanded", "false");
            });
        };
        document.addEventListener("click", this._calTabMapMenuDocClick);
      }

      container.addEventListener("click", (e) => {
        /* 「展开全文 / 收起」必须排在所有 data-caltab-act 之前：
           回顾条目的外层就带 reviewopen，不先拦会直接跳去原文。 */
        const reviewToggle =
          e.target.closest && e.target.closest("[data-review-toggle]");
        if (reviewToggle) {
          e.preventDefault();
          e.stopPropagation();
          this._toggleReviewExpanded(reviewToggle.dataset.reviewToggle);
          this._syncReviewExpandedDom(reviewToggle.dataset.reviewToggle);
          return;
        }
        /* 「打开原文」单独接住，不靠外层 data-cal-id 冒泡 */
        const reviewOpen =
          e.target.closest && e.target.closest("[data-review-open]");
        if (reviewOpen) {
          e.preventDefault();
          e.stopPropagation();
          const id = reviewOpen.dataset.reviewOpen || "";
          if (id) this._gotoCalItem(id);
          return;
        }
        /* —— 任务复选框：必须排在所有「点条目跳文档」之前。
           点方框只切完成状态，不跳走 —— 否则每勾一次就弹出一个标签页。 —— */
        const taskBox =
          e.target.closest && e.target.closest("[data-caltab-taskdone]");
        if (taskBox) {
          e.preventDefault();
          e.stopPropagation();
          const id = taskBox.dataset.caltabTaskdone || "";
          if (id) {
            this._toggleTaskDone(
              container,
              id,
              taskBox.dataset.done !== "1"
            );
          }
          return;
        }
        /* —— 「只看任务」开关：必须排在下面那条 `.north-caltab-typebtn` 之前。
           它复用了类型按钮的样式类（两枚 pill 要长得一样），而那条分支会把它
           当成「展开类型面板」，结果是点了没反应、还莫名弹出个下拉。 —— */
        if (
          e.target.closest &&
          e.target.closest('[data-caltab-act="taskonly"]')
        ) {
          this._calTabTaskOnly = !this._calTabTaskOnly;
          this._paintCalendarTab(container);
          return;
        }
        /* —— 类型筛选：放在最前面拦掉。面板里的项自带 data-cal-type（「全部类型」
           那一项是空串），别让它们落到后面按 data-caltab-act 处理的分支里去 —— */
        if (
          e.target.closest &&
          e.target.closest(".north-caltab-typebtn:not(.north-caltab-taskbtn)")
        ) {
          e.stopPropagation();
          this._calTabTypeMenuOpen = !this._calTabTypeMenuOpen;
          const menu = container.querySelector(".north-caltab-typemenu");
          /* 一定要挑「类型」那枚：选择器写宽了会选中旁边的「任务」按钮，
             它没有下拉可开，高亮也会串到错误的那一枚上。 */
          const btn = container.querySelector(
            ".north-caltab-typebtn:not(.north-caltab-taskbtn)"
          );
          if (menu) menu.classList.toggle("open", this._calTabTypeMenuOpen);
          if (btn) {
            btn.classList.toggle(
              "active",
              this._calTabTypeMenuOpen || this._calTabTypeFilter.size > 0
            );
          }
          return;
        }
        const typeOpt = e.target.closest && e.target.closest("[data-cal-type]");
        if (typeOpt) {
          const name = typeOpt.dataset.calType || "";
          if (!name) {
            /* 「全部类型」就是清空筛选 */
            this._calTabTypeFilter.clear();
          } else if (this._calTabTypeFilter.has(name)) {
            this._calTabTypeFilter.delete(name);
          } else {
            this._calTabTypeFilter.add(name);
          }
          /* 面板保持打开，方便连着勾几个；重绘会把面板恢复成打开态 */
          this._calTabTypeMenuOpen = true;
          this._paintCalendarTab(container);
          return;
        }

        /* —— 表格视图工具行：筛选面板开合 / 面板里的 chips / 清除 / 清空搜索。
           类型 chips 写的是共用的 _calTabTypeFilter（与工具栏那份同步），
           时间 chips 是单选（再点一次选中的就回到「全部」）。 —— */
        /* —— 工作台两张「类型」卡的卡头控件：周期 pill / 翻页 / 「今」。
           与统计视图「时长统计」那套局部周期同款：切换只换粒度、翻页只挪
           这张卡自己的锚点，互不干扰，也不碰顶栏那段窗口。 —— */
        /* —— 工作台的页内分类 ——
           只改内存状态再重绘，不落盘：切分类是最频繁的交互，不该每次都写盘。
           重绘后 _fitBoardCharts 会照着新的 chartbox 重新成图，
           所以切到「指标」那张折线当场就是对的宽度，不用等第二次重绘。 */
        const boardTab =
          e.target.closest && e.target.closest("[data-board-tab]");
        if (boardTab) {
          const v = boardTab.dataset.boardTab || "";
          if (BOARD_TAB_VALUES.indexOf(v) >= 0 && v !== this._calTabBoardTab) {
            this._calTabBoardTab = v;
            this._paintCalendarTab(container);
          }
          return;
        }
        const bcardPeriod =
          e.target.closest && e.target.closest("[data-bcard-period]");
        if (bcardPeriod) {
          const raw = bcardPeriod.dataset.bcardPeriod || "";
          const i = raw.indexOf(":");
          if (i > 0) {
            this._boardCardSetPeriod(raw.slice(0, i), raw.slice(i + 1));
            this._paintCalendarTab(container);
          }
          return;
        }
        const bcardNav = e.target.closest && e.target.closest("[data-bcard-nav]");
        if (bcardNav) {
          const raw = bcardNav.dataset.bcardNav || "";
          const i = raw.indexOf(":");
          if (i > 0) {
            this._boardCardStep(raw.slice(0, i), raw.slice(i + 1) === "next" ? 1 : -1);
            this._paintCalendarTab(container);
          }
          return;
        }
        const bcardToday =
          e.target.closest && e.target.closest("[data-bcard-today]");
        if (bcardToday) {
          /* 「今」：把这张卡拉回「今天」——
             时间轴回到今天那一天的日视图，其余两张卡回到各自的默认周期。
             复位的落点统一走 _boardCardReset（默认值只有一处）。 */
          const scope = bcardToday.dataset.bcardToday || "";
          if (scope === "tl") {
            /* 这张卡默认就是「跟工作台窗口的右端走」，所以要让它在**今天**，
               最自然的做法是把窗口右端也放回今天 —— 不然会出现
               「时间轴是今天、热力图还停在上个月」这种同一屏对不上的状态。
               换句话说：这一颗就是「这一屏回今天」的快捷方式。 */
            this._calTabStatsAnchor = new Date();
            this._calTabBoardDay = null;
            this._boardCardReset("tl");
          } else {
            this._calTabBoardDay = null;
            /* 时长汇总的默认周期是「月」不是「近一年」——
               它算的是"这段时间各类型各花了多久"，按年看每行几百小时、
               长短差异被压平（这个字面量别再写死成 "board"）。 */
            this._boardCardReset(scope);
          }
          this._paintCalendarTab(container);
          return;
        }
        if (
          e.target.closest &&
          e.target.closest(".north-caltab-filterbtn")
        ) {
          this._calTabTableFilterOpen = !this._calTabTableFilterOpen;
          this._paintCalendarTab(container);
          return;
        }
        const tChip = e.target.closest && e.target.closest("[data-caltab-tfilter]");
        if (tChip) {
          const name = tChip.dataset.caltabTfilter || "";
          if (this._calTabTypeFilter.has(name)) this._calTabTypeFilter.delete(name);
          else this._calTabTypeFilter.add(name);
          this._paintCalendarTab(container);
          return;
        }
        const tTime = e.target.closest && e.target.closest("[data-caltab-tftime]");
        if (tTime) {
          const v = tTime.dataset.caltabTftime || "";
          this._calTabTableTimeFilter = this._calTabTableTimeFilter === v ? "" : v;
          this._paintCalendarTab(container);
          return;
        }
        if (e.target.closest && e.target.closest("[data-caltab-filter-clear]")) {
          this._calTabTypeFilter.clear();
          this._calTabTableTimeFilter = "";
          this._calTabTableSearch = "";
          this._paintCalendarTab(container);
          return;
        }
        if (e.target.closest && e.target.closest("[data-caltab-search-clear]")) {
          this._calTabTableSearch = "";
          this._paintCalendarTab(container);
          return;
        }

        /* —— 习惯「范围」的自绘日历：开合字段 / 翻月 / 选日期。
           同一份日历两处共用：
           scope 为空 → 顶部那对全局日期（data.habitRange[start|end]）；
           scope = 习惯名 → 那张习惯卡自己的查看窗口。
           起止写反了也没关系，两边都会自动对调。 —— */
        const rangeBtn =
          e.target.closest && e.target.closest("[data-caltab-rangebtn]");
        if (rangeBtn) {
          const which = rangeBtn.dataset.caltabRangebtn || "start";
          const scope = rangeBtn.dataset.caltabRangescope || "";
          const same =
            this._calTabHabitRangePick === which &&
            (this._calTabHabitRangeScope || "") === scope;
          if (same) {
            this._calTabHabitRangePick = "";
            this._calTabHabitRangeScope = "";
          } else {
            this._calTabHabitRangePick = which;
            this._calTabHabitRangeScope = scope;
            /* 打开时让弹层先停在所选字段当前的那个月 */
            const win = scope
              ? this._habitViewRange(scope) || this._habitRangeWindow()
              : this._habitRangeWindow();
            const d = which === "start" ? win.start : win.end;
            this._calTabHabitRangeView = new Date(
              d.getFullYear(),
              d.getMonth(),
              1
            );
          }
          this._paintCalendarTab(container);
          return;
        }
        const rangeNav =
          e.target.closest && e.target.closest("[data-caltab-rangenav]");
        if (rangeNav) {
          const dir = rangeNav.dataset.caltabRangenav === "next" ? 1 : -1;
          const view =
            this._calTabHabitRangeView instanceof Date
              ? this._calTabHabitRangeView
              : new Date();
          this._calTabHabitRangeView = new Date(
            view.getFullYear(),
            view.getMonth() + dir,
            1
          );
          this._paintCalendarTab(container);
          return;
        }
        const rangePick =
          e.target.closest && e.target.closest("[data-caltab-rangepick]");
        if (rangePick) {
          const key = rangePick.dataset.caltabRangepick || "";
          if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
            const which = this._calTabHabitRangePick || "start";
            const scope = this._calTabHabitRangeScope || "";
            if (scope) {
              /* 写进这张习惯卡自己的窗口：另一头保持原样（还没有就用当前
                 生效的那一段补上），所以先点哪个字段都行 */
              const w =
                this._habitViewRange(scope) || this._habitRangeWindow();
              this._habitSetView(
                scope,
                "custom",
                which === "start" ? key : w.startKey,
                which === "end" ? key : w.endKey
              );
            } else {
              /* 全局范围落盘：重启思源后再次进范围还是这一段 */
              const next = Object.assign({}, this.data.habitRange || {});
              next[which] = key;
              this.data.habitRange = next;
              this._persist("保存习惯范围");
            }
          }
          this._calTabHabitRangePick = "";
          this._calTabHabitRangeScope = "";
          this._paintCalendarTab(container);
          return;
        }

        /* —— 修改记录弹窗：优先处理（它的遮罩/关闭也复用了 .north-caltab-modal-* 类，
           不先拦住会被下面的「关闭当天列表弹窗」误判）—— */
        if (e.target.closest && e.target.closest("#northCaltabEdit")) {
          if (e.target.closest("[data-cal-edit-save]")) {
            this._saveCalEdit(container);
            return;
          }
          if (
            e.target.closest("[data-cal-edit-close]") ||
            e.target.closest(".north-caltab-modal-bg")
          ) {
            this._closeCalEdit(container);
            return;
          }
          return; /* 点在输入框等其它地方：保持打开 */
        }
        /* 关闭弹窗：点遮罩背景或右上角 ✕ */
        if (
          e.target.closest &&
          (e.target.closest(".north-caltab-modal-bg") ||
            e.target.closest(".north-caltab-modal-close"))
        ) {
          const modal = container.querySelector("#northCaltabModal");
          if (modal) modal.style.display = "none";
          /* 关掉就把「哪天开着」也清掉，免得之后勾任务时又把它弹回来 */
          this._calTabDayModalKey = "";
          return;
        }
        /* 段位切换：月 / 周 / 三 / 日 —— 四个都接上视图了，切过去就重绘。
           这里保留「不在 CAL_TAB_VIEWS 里就只切高亮」这条兜底：以后再加段位
           时，忘了接视图也不会点出一个空白页。注意这类段位不能走重绘那条路 ——
           重绘会把高亮重置回当前视图，点了立刻弹回，看着像坏了。 */
        const seg = e.target.closest && e.target.closest("[data-caltab-view]");
        if (seg) {
          const want = seg.dataset.caltabView;
          if (
            CAL_TAB_VIEWS.indexOf(want) >= 0 &&
            this._calViewOn(want) &&
            this._calTabView !== want
          ) {
            this._calTabView = want;
            /* 切回月视图时丢掉它自己的翻看位置，让它回到焦点日所在的那一个月 ——
               否则会出现「日视图停在 8 月 5 日，切到月视图却停在 11 月」这种对不上的状态 */
            if (want === "month") this._calTabMonth = null;
            /* 图谱与月历共用月份锚点，切过来时若月历正停在一个「翻看位置」，
               就沿用那个月 —— 两者读的是同一件事（这个月），不该各停一处。 */
            this._paintCalendarTab(container);
            return;
          }
          container.querySelectorAll("[data-caltab-view]").forEach((b) =>
            b.classList.toggle("active", b === seg)
          );
          return;
        }
        /* 图谱自己的筛选条：日期（全月 / 单日整月日历）、类型（多选）
           与自定义筛选（日期区间 / 关键词 / 时段 / 任务状态）。
           类型筛选复用顶部工具栏的 _calTabTypeFilter，与其它视图同一口径。
           这些按钮都排在 data-cal-id 之前，避免被当成记录点击。 */
        const mapLayout =
          e.target.closest && e.target.closest("[data-caltab-map-layout]");
        if (mapLayout) {
          const layout = mapLayout.dataset.caltabMapLayout || "";
          if (layout === "time" || layout === "type") {
            this._calTabMapLayout = layout;
            this._calTabMapMenu = "";
            this._calTabMapMonthPick = 0;
            this._paintCalendarTab(container);
          }
          return;
        }
        const mapMenuBtn =
          e.target.closest && e.target.closest("[data-caltab-map-menu]");
        if (mapMenuBtn) {
          const which = mapMenuBtn.dataset.caltabMapMenu || "";
          const known =
            which === "date" || which === "type" || which === "custom";
          const open = known
            ? this._calTabMapMenu === which
              ? ""
              : which
            : "";
          this._calTabMapMenu = open;
          this._calTabMapMonthPick = 0;
          this._paintCalendarTab(container);
          return;
        }
        /* 图谱月份栏：上 / 下个月、回到本月。日历与图谱共用 _calTabMonth，
           所以切完月份主标题和整张图谱一起跟着走。 */
        const mapMonthNav =
          e.target.closest && e.target.closest("[data-caltab-map-month]");
        if (mapMonthNav) {
          const action = mapMonthNav.dataset.caltabMapMonth || "";
          const base = this._calMonthAnchor();
          let target = null;
          if (action === "-1") {
            target = new Date(base.getFullYear(), base.getMonth() - 1, 1);
          } else if (action === "1") {
            target = new Date(base.getFullYear(), base.getMonth() + 1, 1);
          } else if (action === "today") {
            const now = new Date();
            target = new Date(now.getFullYear(), now.getMonth(), 1);
          }
          if (target) {
            this._calMapGoMonth(target.getFullYear(), target.getMonth());
          }
          this._paintCalendarTab(container);
          return;
        }
        /* 年月标题：展开 / 收起年月选择器，不改当前正在看的月份。 */
        const mapMonthPick =
          e.target.closest && e.target.closest("[data-caltab-map-monthpick]");
        if (mapMonthPick) {
          if (this._calMapPickYear()) {
            this._calTabMapMonthPick = 0;
          } else {
            const base = this._calMonthAnchor();
            this._calTabMapMonthPick = Math.min(
              2099,
              Math.max(1900, base.getFullYear())
            );
          }
          this._paintCalendarTab(container);
          return;
        }
        /* 年月选择器里逐年切换，还没落定到某个月。 */
        const mapPickYear =
          e.target.closest && e.target.closest("[data-caltab-map-pickyear]");
        if (mapPickYear) {
          const currentPick =
            this._calMapPickYear() ||
            Math.min(2099, Math.max(1900, this._calMonthAnchor().getFullYear()));
          const delta =
            (mapPickYear.dataset.caltabMapPickyear || "") === "-1" ? -1 : 1;
          this._calTabMapMonthPick = Math.min(
            2099,
            Math.max(1900, currentPick + delta)
          );
          this._paintCalendarTab(container);
          return;
        }
        /* 年月选择器里点月份：这才真正切图谱月份，单日与日期区间随即让位。 */
        const mapPickMonth =
          e.target.closest && e.target.closest("[data-caltab-map-pickmonth]");
        if (mapPickMonth) {
          const openYear = this._calMapPickYear();
          const pickedMonth = Number(
            mapPickMonth.dataset.caltabMapPickmonth
          );
          if (
            openYear &&
            Number.isInteger(pickedMonth) &&
            pickedMonth >= 0 &&
            pickedMonth <= 11
          ) {
            this._calMapGoMonth(openYear, pickedMonth);
          }
          this._paintCalendarTab(container);
          return;
        }
        const mapDate =
          e.target.closest && e.target.closest("[data-caltab-map-date]");
        if (mapDate) {
          const key = mapDate.dataset.caltabMapDate || "";
          if (key) {
            const win = this._calMapWindow();
            const head = `${win.year}-${pad2(win.month + 1)}`;
            if (key.slice(0, 7) !== head) {
              const parts = key.split("-").map((x) => parseInt(x, 10));
              this._calMapGoMonth(parts[0], parts[1] - 1);
            }
          }
          this._calTabMapDateKey = key;
          this._calTabMapMenu = "";
          this._calTabMapMonthPick = 0;
          /* 单日快捷筛选与自定义日期区间互斥：点了具体一天 / 全月，
             就把区间清掉，避免两个日期条件叠在一起筛成空。 */
          const dateCustom = this._calMapCustom();
          if (dateCustom.rangeFrom || dateCustom.rangeTo) {
            dateCustom.rangeFrom = "";
            dateCustom.rangeTo = "";
          }
          if (key) {
            if (!(this._calTabMapExpanded instanceof Set)) {
              this._calTabMapExpanded = new Set();
            }
            this._calTabMapExpanded.add("day:" + key);
          } else {
            this._calMapRevealLatestDay();
          }
          this._paintCalendarTab(container);
          return;
        }
        const mapTypeFilter =
          e.target.closest && e.target.closest("[data-caltab-map-tfilter]");
        if (mapTypeFilter) {
          const name = mapTypeFilter.dataset.caltabMapTfilter || "";
          if (!(this._calTabTypeFilter instanceof Set)) {
            this._calTabTypeFilter = new Set();
          }
          if (!name) {
            this._calTabTypeFilter.clear();
          } else if (this._calTabTypeFilter.has(name)) {
            this._calTabTypeFilter.delete(name);
          } else {
            this._calTabTypeFilter.add(name);
          }
          /* 类型可多选，面板保持展开，方便连续勾选；点外部才收起。 */
          this._calTabMapMenu = "type";
          /* 选完类型后把最近一个匹配日期展开，结果不会只剩一排收起节点。 */
          const days = this._calMapTree();
          if (days.length) {
            if (!(this._calTabMapExpanded instanceof Set)) {
              this._calTabMapExpanded = new Set();
            }
            this._calTabMapExpanded.add("day:" + days[0].key);
          }
          this._paintCalendarTab(container);
          return;
        }
        /* 自定义筛选 · 日期区间：第一次点选开始日，第二次点选结束日；
           先点后面的再点前面的会自动对调。只点一天就是单日区间。 */
        const mapRangeDay =
          e.target.closest && e.target.closest("[data-caltab-map-range]");
        if (mapRangeDay) {
          const key = mapRangeDay.dataset.caltabMapRange || "";
          if (key) {
            const win = this._calMapWindow();
            const head = `${win.year}-${pad2(win.month + 1)}`;
            if (key.slice(0, 7) !== head) {
              const parts = key.split("-").map((x) => parseInt(x, 10));
              this._calMapGoMonth(parts[0], parts[1] - 1);
            }
            const custom = this._calMapCustom();
            if (!custom.rangeFrom || (custom.rangeFrom && custom.rangeTo)) {
              custom.rangeFrom = key;
              custom.rangeTo = "";
            } else if (key < custom.rangeFrom) {
              custom.rangeTo = custom.rangeFrom;
              custom.rangeFrom = key;
            } else {
              custom.rangeTo = key;
            }
            /* 选了自定义区间，就把单日快捷筛选让出来，避免日期口径打架。 */
            this._calTabMapDateKey = "";
            this._calTabMapMenu = "custom";
            this._calMapRevealLatestDay();
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 自定义筛选 · 时段 / 任务状态：点一下立即生效，面板保持打开方便连续调。 */
        const mapPeriodChip =
          e.target.closest && e.target.closest("[data-caltab-map-period]");
        if (mapPeriodChip) {
          const value = mapPeriodChip.dataset.caltabMapPeriod || "";
          this._calMapCustom().period = value;
          this._calTabMapMenu = "custom";
          this._calMapRevealLatestDay();
          this._paintCalendarTab(container);
          return;
        }
        const mapStatusChip =
          e.target.closest && e.target.closest("[data-caltab-map-status]");
        if (mapStatusChip) {
          const value = mapStatusChip.dataset.caltabMapStatus || "";
          this._calMapCustom().status = value;
          this._calTabMapMenu = "custom";
          this._calMapRevealLatestDay();
          this._paintCalendarTab(container);
          return;
        }
        /* 自定义筛选 · 只清空日期区间，关键词 / 时段 / 状态保留。 */
        const mapCustomReset =
          e.target.closest && e.target.closest("[data-caltab-map-custom-reset]");
        if (mapCustomReset) {
          if ((mapCustomReset.dataset.caltabMapCustomReset || "") === "range") {
            const custom = this._calMapCustom();
            custom.rangeFrom = "";
            custom.rangeTo = "";
            this._calTabMapMenu = "custom";
            this._calTabMapMonthPick = 0;
            this._calMapRevealLatestDay();
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 自定义筛选 · 清空全部自定义条件，面板保持打开。 */
        const mapCustomClear =
          e.target.closest && e.target.closest("[data-caltab-map-custom-clear]");
        if (mapCustomClear) {
          this._resetCalMapCustom();
          this._calTabMapMenu = "custom";
          this._calTabMapMonthPick = 0;
          this._calMapRevealLatestDay();
          this._paintCalendarTab(container);
          return;
        }
        /* 自定义筛选 · 清空关键词输入框，清完把焦点留在输入框里方便重新输入。 */
        const mapKwClear =
          e.target.closest &&
          e.target.closest("[data-caltab-map-custom-kwclear]");
        if (mapKwClear) {
          this._calMapCustom().kw = "";
          if (this._calTabMapKwTimer) {
            clearTimeout(this._calTabMapKwTimer);
            this._calTabMapKwTimer = null;
          }
          this._calTabMapKwFocus = true;
          this._calTabMapMenu = "custom";
          this._calMapRevealLatestDay();
          this._paintCalendarTab(container);
          return;
        }
        const mapClear =
          e.target.closest && e.target.closest("[data-caltab-map-clear]");
        if (mapClear) {
          this._calTabMapDateKey = "";
          if (this._calTabTypeFilter instanceof Set) {
            this._calTabTypeFilter.clear();
          }
          this._calTabTaskOnly = false;
          this._resetCalMapCustom();
          this._calTabMapMenu = "";
          this._calTabMapMonthPick = 0;
          this._calMapRevealLatestDay();
          this._paintCalendarTab(container);
          return;
        }
        /* 图谱节点展开 / 收起：日期键与类型键都走这一条。
           类型键带日期和分组，同一种类型在不同日期下互不牵连。 */
        const mapToggle =
          e.target.closest && e.target.closest("[data-caltab-map-toggle]");
        if (mapToggle) {
          const key = mapToggle.dataset.caltabMapToggle || "";
          if (key) {
            if (!(this._calTabMapExpanded instanceof Set)) {
              this._calTabMapExpanded = new Set();
            }
            if (this._calTabMapExpanded.has(key)) {
              this._calTabMapExpanded.delete(key);
            } else {
              this._calTabMapExpanded.add(key);
            }
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 指标段位：卡片上的尺度段位（日 / 周 / 月）。同一份记录换个粒度看，
           只重绘这一屏 —— 重绘后按 _calTabMetricScale 恢复高亮。 */
        const metricScale =
          e.target.closest && e.target.closest("[data-caltab-metric-scale]");
        if (metricScale) {
          const name = metricScale.dataset.caltabMetricName || "";
          const v = metricScale.dataset.caltabMetricScale || "";
          if (name && METRIC_SCALES.some((o) => o.value === v)) {
            if (!this._calTabMetricScale) this._calTabMetricScale = {};
            this._calTabMetricScale[name] = v;
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 指标段位：查看范围（近 30 天 / 近 90 天 / 近一年 / 全部） */
        const metricScope =
          e.target.closest && e.target.closest("[data-caltab-metric-scope]");
        if (metricScope) {
          this._calTabMetricScope =
            metricScope.dataset.caltabMetricScope || METRIC_SCOPE_DEFAULT;
          this._paintCalendarTab(container);
          return;
        }
        /* 统计柱子：周 / 月跳到那天的日视图，年跳到那月的月视图 */
        const statBar = e.target.closest && e.target.closest("[data-caltab-statbar]");
        if (statBar) {
          const v = String(statBar.dataset.caltabStatbar || "");
          let m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
          if (m) {
            this._calTabAnchor = new Date(+m[1], +m[2] - 1, +m[3]);
            this._calTabView = this._calPickView("day");
            this._paintCalendarTab(container);
            return;
          }
          m = v.match(/^(\d{4})-(\d{2})$/);
          if (m) {
            this._calTabAnchor = new Date(+m[1], +m[2] - 1, 1);
            this._calTabMonth = null;
            this._calTabView = this._calPickView("month");
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 习惯分组卡 / 节头：展开或收起该分组。状态落盘（habitGroupExpanded），
           下次回来保持；重绘整个标签页让卡片与节两种形态即时切换 */
        /* —— 习惯关系图（前置习惯）——
           四件事：展开 / 收起（落盘）、进出编辑模式、选中一张卡、给选中的卡
           勾 / 取消一个前置习惯。都只改状态再重绘，DOM 全是现画的。 —— */
        const chainToggle =
          e.target.closest && e.target.closest("[data-caltab-chaintoggle]");
        if (chainToggle) {
          this.data.habitChainOpen = !this._habitChainOpen();
          this._persist("保存习惯关系图展开");
          this._paintCalendarTab(container);
          return;
        }
        const chainEditBtn =
          e.target.closest && e.target.closest("[data-caltab-chainedit]");
        if (chainEditBtn) {
          this._calTabChainEdit = !this._calTabChainEdit;
          if (!this._calTabChainEdit) this._calTabChainPick = "";
          this._paintCalendarTab(container);
          return;
        }
        /* 选卡：编辑模式下点一张卡 = 选中它（再点一次取消）；非编辑模式下
           点卡不动状态 —— 图是「看」的，选中态只在编辑时才有意义。 */
        const chainPick =
          e.target.closest && e.target.closest("[data-caltab-chainpick]");
        if (chainPick) {
          if (this._calTabChainEdit) {
            const t = chainPick.dataset.caltabChainpick || "";
            this._calTabChainPick = this._calTabChainPick === t ? "" : t;
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 勾 / 取消一个前置习惯 */
        const chainCand =
          e.target.closest && e.target.closest("[data-caltab-chaincand]");
        if (chainCand) {
          const target = chainCand.dataset.caltabChaintarget || "";
          const cand = chainCand.dataset.caltabChaincand || "";
          const res = this._habitTogglePre(target, cand);
          if (res === "cycle") {
            showMessage(`${NAME}：这么连会让关系绕回自己，换一个吧`);
          } else if (res === "added" || res === "removed") {
            const cfg = this._habitConfig(target);
            showMessage(
              `${NAME}：${cfg.alias || target} ${
                res === "added" ? "的前置习惯已加上" : "的前置习惯已去掉"
              }`
            );
          }
          this._paintCalendarTab(container);
          return;
        }
        /* 清空某个习惯的全部前置关系 */
        const chainClear =
          e.target.closest && e.target.closest("[data-caltab-chainclear]");
        if (chainClear) {
          const target = chainClear.dataset.caltabChainclear || "";
          if (target) this._habitSetPre(target, []);
          this._paintCalendarTab(container);
          return;
        }
        const grpToggle =
          e.target.closest && e.target.closest("[data-habitgrp-toggle]");
        if (grpToggle) {
          const name = grpToggle.dataset.habitgrpToggle;
          const openMap = Object.assign({}, this.data.habitGroupExpanded || {});
          if (openMap[name]) delete openMap[name];
          else openMap[name] = true;
          this.data.habitGroupExpanded = openMap;
          this._persist("保存习惯分组展开");
          this._paintCalendarTab(container);
          return;
        }
        /* 习惯卡上的「查看窗口」胶囊：就地展开 / 收起设置条。不做浮层，
           重绘后靠 _calTabHabitViewOpen 恢复。 */
        const habitViewBtn =
          e.target.closest && e.target.closest("[data-caltab-habitview]");
        if (habitViewBtn) {
          const t = habitViewBtn.dataset.caltabHabitview || "";
          this._calTabHabitViewOpen = this._calTabHabitViewOpen === t ? "" : t;
          this._calTabHabitRangePick = "";
          this._calTabHabitRangeScope = "";
          this._paintCalendarTab(container);
          return;
        }
        /* 查看窗口的快捷预设：「跟随顶部」= 清掉这个习惯的窗口（回到默认视角）；
           「自定义」= 以当前正在看的那一段为起点，再用两枚日期字段微调。 */
        const habitViewPre =
          e.target.closest && e.target.closest("[data-caltab-habitvpreset]");
        if (habitViewPre) {
          const t = habitViewPre.dataset.caltabHabitvtype || "";
          const p = habitViewPre.dataset.caltabHabitvpreset || "";
          if (t) {
            if (p === "custom") {
              const w = this._habitViewRange(t) || this._habitRangeWindow();
              this._habitSetView(t, "custom", w.startKey, w.endKey);
              this._calTabHabitViewOpen = t;
            } else {
              this._habitSetView(t, p);
              this._calTabHabitViewOpen = "";
            }
            /* 设窗口只落盘，**不动顶部段位、不动锚点** —— 日 / 周 / 月 / 年
               正看着的时候配个窗口，不该把整个屏幕拽去「范围」。
               什么时候生效面板上的提示写着（「顶部段位切到「范围」时生效」），
               胶囊标签也会立刻换成所选窗口，反馈看得见，不用抢段位的活。 */
          }
          this._calTabHabitRangePick = "";
          this._calTabHabitRangeScope = "";
          this._paintCalendarTab(container);
          return;
        }
        /* 习惯视图：周期段位切换（日 / 周 / 月 / 年 / 范围）。
           切换时锚点回到今天（月视图锚到 1 号，避免 setMonth 溢出到下个月）。
           范围的起止日期已落盘持久 —— 切走再切回范围，还是上次选的那一段。
           注意这是**默认视角**：单独配过查看窗口的习惯不跟着它动。 */
        const habitPerBtn =
          e.target.closest && e.target.closest("[data-caltab-habitper]");
        if (habitPerBtn) {
          const p = habitPerBtn.dataset.caltabHabitper;
          if (["day", "week", "month", "year", "range"].indexOf(p) >= 0) {
            this._calTabHabitPeriod = p;
            this._calTabHabitAnchor = new Date();
            if (p === "month") this._calTabHabitAnchor.setDate(1);
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 习惯格子：跳到那一天的日视图（和统计柱子走同一条路，
           都是「点一个日期 → 去那一天看看」） */
        const habitCell =
          e.target.closest && e.target.closest("[data-caltab-habitday]");
        if (habitCell) {
          const hm = String(habitCell.dataset.caltabHabitday || "").match(
            /^(\d{4})-(\d{2})-(\d{2})$/
          );
          if (hm) {
            this._calTabAnchor = new Date(+hm[1], +hm[2] - 1, +hm[3]);
            this._calTabView = this._calPickView("day");
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 类型分布：局部周期切换（锚点回到今天）与翻页。
           注意它**保留了自己的小周期**（与合并时长统计之前一样）——
           那一块看的是「某个日 / 周 / 月 / 年里各类型的占比」，
           与页面周期是两件事，所以给它自己一套锚点是有意的。
           （原「时长统计」那一套同理，已随那段区块一起并掉，
           时长口径现在统一走工作台那张卡，见 _buildStatsParts 的说明。） */
        const typePeriodBtn = e.target.closest && e.target.closest("[data-caltab-typeperiod]");
        if (typePeriodBtn) {
          const p = typePeriodBtn.dataset.caltabTypeperiod;
          if (["day", "week", "month", "year"].indexOf(p) >= 0) {
            this._calTabTypePeriod = p;
            this._calTabTypeAnchor = new Date();
            this._paintCalendarTab(container);
          }
          return;
        }
        const typeNavBtn = e.target.closest && e.target.closest("[data-caltab-typenav]");
        if (typeNavBtn) {
          const dir = typeNavBtn.dataset.caltabTypenav === "next" ? 1 : -1;
          const p = this._calTabTypePeriod || "month";
          const a = new Date(
            this._calTabTypeAnchor instanceof Date ? this._calTabTypeAnchor : new Date()
          );
          if (p === "day") a.setDate(a.getDate() + dir);
          else if (p === "month") a.setMonth(a.getMonth() + dir);
          else if (p === "year") a.setFullYear(a.getFullYear() + dir);
          else a.setDate(a.getDate() + 7 * dir);
          this._calTabTypeAnchor = a;
          this._paintCalendarTab(container);
          return;
        }
        /* 翻页 / 回到今天 */
        const btn = e.target.closest && e.target.closest("[data-caltab-act]");
        if (btn) {
          const act = btn.dataset.caltabAct;
          /* 「只看任务」：一个开关，不碰类型筛选（两者是与关系，能叠着用）。
             只活在内存里，所以这里只改状态 + 重绘，不写盘。 */
          if (act === "taskonly") {
            this._calTabTaskOnly = !this._calTabTaskOnly;
            this._paintCalendarTab(container);
            return;
          }
          if (act === "today") {
            /* 工作台（合并后的总览段位）的「今天」：周期锚点回到今天 ——
               「过去一年」那张热力图、分布、走势、指标都锚在它上面，一起回来。
               这是这一屏的「全部复位」：只复位一半会留下「窗口回今天了、
               卡还停在上个月」这种对不上的状态。 */
            if (this._calTabView === "board") {
              this._calTabStatsAnchor = new Date();
              this._calTabBoardDay = null;
              /* 每张卡各回**自己**的默认周期（时长汇总 = 月 / 时间轴 = 日，
                 见 BOARD_CARD_PERIOD_DEFAULT）。别再在这里写死字面量 —— 那样改了默认值就会漏掉这一处。 */
              this._boardCardReset("dur");
              this._boardCardReset("tl");
              this._paintCalendarTab(container);
              return;
            }
            /* 习惯视图的「今天」：锚点回到今天；范围模式清掉顶部那对全局日期
               （落盘恢复默认 —— 下次进范围也是默认的「本月 1 号 ~ 月末」）。
               单独配过「查看窗口」的习惯看的是自己那一段，不受影响，要改就在
               它卡上那枚胶囊里改。顺便收起设置条。 */
            if (this._calTabView === "habit") {
              this._calTabHabitAnchor = new Date();
              this._calTabHabitViewOpen = "";
              this._calTabHabitRangePick = "";
              this._calTabHabitRangeScope = "";
              if ((this._calTabHabitPeriod || "year") === "range") {
                this.data.habitRange = null;
                this._persist("重置习惯范围");
              }
              this._paintCalendarTab(container);
              return;
            }
            /* 指标视图的「今天」：窗口锚点清回今天（默认状态） */
            if (this._calTabView === "metric") {
              this._calTabMetricAnchor = null;
              this._paintCalendarTab(container);
              return;
            }
            this._calTabAnchor = new Date();
            /* 月视图看的是 _calTabMonth，所以要一并清掉它 —— 一清就跟焦点日走，
               两种视图下「今天」都回到当月 / 当周 / 当日 */
            this._calTabMonth = null;
            this._paintCalendarTab(container);
            return;
          }
          /* 刷新：清掉数据缓存强制重拉（数据源可能是「记录」也可能是「文档」），再重绘 */
          if (act === "refresh") {
            this._lifelogDockCache = null;
            this._calDocsCache = null;
            this._refreshCalendarTabs();
            return;
          }
          /* 设置：打开「设置」弹窗（左侧导航 + 右侧内容，与侧边栏那套设置同一份内容）。
             关窗时弹窗自己会重绘日历，类型 / 颜色的变动照常反映。 */
          if (act === "settings") {
            /* 按钮上写了 data-settings-group 的（如指标空态）直接落到那个分区 */
            this._openSettingsModal(btn.dataset.settingsGroup || "");
            return;
          }
          /* 工作台上的「打开今天的日记」：与「打开今日日记」同一个入口 */
          if (act === "todaydiary") {
            this._openDailyNote();
            return;
          }
          /* 回顾：换一批（把换批序号 +1 再重绘）/ 打开某条旧记录 */
          if (act === "reviewnext") {
            /* 序号与它所属的周期一起更新（见 _reviewPicks 里按周期归零的说明）。
               周期 key 只在一处算（_reviewPeriod），不另算一份，
               免得跨零点 / 跨周时两边不一致。 */
            const periodKey = this._reviewPeriod().key;
            this._reviewRound =
              (this._reviewRoundDay === periodKey
                ? Number(this._reviewRound) || 0
                : 0) + 1;
            this._reviewRoundDay = periodKey;
            this._paintCalendarTab(container);
            return;
          }
          if (act === "reviewopen") {
            const id = btn.dataset.calId || "";
            if (id) this._gotoCalItem(id);
            return;
          }
          /* 工作台热力图上的某一格：把「类型时间轴」钉在那一天（点「今天」清掉）。
             热力图本身是「哪几天有记录」的密度图，钉住一天正好补上「那天怎么过的」，
             两处读数因此连得起来；再点同一格 = 取消钉住，回到窗口右端。 */
          if (act === "boardday") {
            const key = btn.dataset.caltabDay || "";
            if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
              this._calTabBoardDay = this._calTabBoardDay === key ? null : key;
              /* 点格子 = 想看那一天，时间轴顺手切回「日」这一档，
                 否则它在「周 / 月」档上，点了格子什么也看不出来。
                 这里的 "day" **不是"默认值"**（默认值在 BOARD_CARD_PERIOD_DEFAULT），
                 而是"你点了一天、就看那一天"的语义 —— 所以它不该走 _boardCardReset。 */
              if (this._calTabBoardDay) {
                this._calTabBoardTlPeriod = "day";
                this._calTabBoardTlAnchor = null;
              }
              this._paintCalendarTab(container);
            }
            return;
          }
          if (act === "boarddayclear") {
            this._calTabBoardDay = null;
            this._calTabBoardTlAnchor = null;
            this._paintCalendarTab(container);
            return;
          }
          /* 习惯视图按当前周期翻：日 ±1 天、周 ±7 天、月 ±1 月、年 ±1 年；
             范围整段平移（窗口长度不变）。锚点自己存，不碰日历焦点日，
             也不碰统计的周期锚点。 */
          if (this._calTabView === "habit") {
            const p = this._calTabHabitPeriod || "year";
            const a = new Date(
              this._calTabHabitAnchor instanceof Date
                ? this._calTabHabitAnchor
                : new Date()
            );
            const dir = act === "next" ? 1 : -1;
            if (p === "day") a.setDate(a.getDate() + dir);
            else if (p === "week") a.setDate(a.getDate() + 7 * dir);
            else if (p === "month") a.setMonth(a.getMonth() + dir);
            else if (p === "year") a.setFullYear(a.getFullYear() + dir);
            else {
              /* 范围模式：整段窗口往前 / 往后挪一段（落盘）。
                 顺手把各习惯**自定义**的窗口也按各自的长度一起平移 ——
                 不然按一下「下一段」，只有用「默认」的习惯动了、配过窗口的
                 原地不动，看着就像坏了。预设（本月 / 近 N 天）锚定的是「今天」，
                 本来就不该跟着时间轴跑，所以不参与平移。 */
              const fk = (d) =>
                d.getFullYear() +
                "-" +
                String(d.getMonth() + 1).padStart(2, "0") +
                "-" +
                String(d.getDate()).padStart(2, "0");
              /* 整月窗口（几月 1 号到那月月末）按月翻，翻出来还是整月 ——
                 按月长平移的话 9/1~9/30 会翻成 10/1~10/30，看着不像「下一个月」。
                 其它窗口（自定义的任意区间）就按自己的天数整段平移。 */
              const shiftWin = (s, e) => {
                const lastDay = new Date(
                  e.getFullYear(),
                  e.getMonth() + 1,
                  0
                ).getDate();
                if (s.getDate() === 1 && e.getDate() === lastDay) {
                  return {
                    start: fk(new Date(s.getFullYear(), s.getMonth() + dir, 1)),
                    end: fk(new Date(s.getFullYear(), s.getMonth() + dir + 1, 0)),
                  };
                }
                const len = Math.round((e - s) / 86400000) + 1;
                return {
                  start: fk(new Date(s.getTime() + len * dir * 86400000)),
                  end: fk(new Date(e.getTime() + len * dir * 86400000)),
                };
              };
              const rw = this._habitRangeWindow();
              this.data.habitRange = shiftWin(rw.start, rw.end);
              const all = Object.assign({}, this.data.habitViews || {});
              let moved = false;
              Object.keys(all).forEach((t) => {
                const raw = all[t];
                if (!raw || raw.preset !== "custom") return;
                const w = this._habitViewRange(t);
                if (!w) return;
                all[t] = Object.assign({}, raw, shiftWin(w.start, w.end));
                moved = true;
              });
              if (moved) this.data.habitViews = all;
              this._persist("保存习惯范围");
            }
            this._calTabHabitAnchor = a;
            this._paintCalendarTab(container);
            return;
          }
          /* 工作台（合并后的总览段位）的翻页：挪「记录统计」那套周期的锚点
             （不碰日历焦点日）。工作台那段滚动的一年也锚在同一个锚点上，
             所以热力图 / 打卡点阵 / 分布 / 走势会一起跟着动 —— 一屏一个周期。 */
          if (this._calTabView === "board") {
            const a = new Date(
              this._calTabStatsAnchor instanceof Date ? this._calTabStatsAnchor : new Date()
            );
            const dir = act === "next" ? 1 : -1;
            const p = this._calTabStatsPeriod || "year";
            /* 四档都要有对应步长：少了「日」这一档，周期是「日」时按一下会跳一个月 */
            if (p === "day") a.setDate(a.getDate() + dir);
            else if (p === "week") a.setDate(a.getDate() + 7 * dir);
            else if (p === "year") a.setFullYear(a.getFullYear() + dir);
            else a.setMonth(a.getMonth() + dir);
            this._calTabStatsAnchor = a;
            this._paintCalendarTab(container);
            return;
          }
          /* 表格视图按月翻：它看的是「月视图停在的月份」（两者共用同一个锚点），
             所以月视图 → 表格切过去是连续的，翻页体感也和月视图一致。
             不能走下面那条「时间轴按天翻」的通用分支 —— 表格是按月成篇的。 */
          if (this._calTabView === "table") {
            const base = this._calMonthAnchor();
            this._calTabMonth = new Date(
              base.getFullYear(),
              base.getMonth() + (act === "next" ? 1 : -1),
              1
            );
            this._paintCalendarTab(container);
            return;
          }
          /* 图谱与月历、表格共用同一个月份锚点：从月历切过来是同一个月份，
             翻页体感也一致。它按整月成图，不走下面「时间轴按天翻」的通用分支。 */
          if (this._calTabView === "map") {
            const base = this._calMonthAnchor();
            this._calTabMonth = new Date(
              base.getFullYear(),
              base.getMonth() + (act === "next" ? 1 : -1),
              1
            );
            this._paintCalendarTab(container);
            return;
          }
          /* 指标视图：按当前「查看范围」的步长平移窗口（范围=全部时按 30 天挪）。
             锚点不越过今天 —— 到了今天就到尽头，再往后按不动（空数据的方向没什么可看），
             想回当下按「今天」。这样顶栏那组翻页在当前视图里是真管用的。 */
          if (this._calTabView === "metric") {
            const days = parseInt(this._calTabMetricScope, 10);
            const step = Number.isFinite(days) && days > 0 ? days : 30;
            const base = new Date(
              this._calTabMetricAnchor instanceof Date ? this._calTabMetricAnchor : new Date()
            );
            base.setDate(base.getDate() + (act === "next" ? step : -step));
            const limit = new Date();
            limit.setHours(23, 59, 59, 999);
            if (base.getTime() > limit.getTime()) base.setTime(limit.getTime());
            this._calTabMetricAnchor = base;
            this._paintCalendarTab(container);
            return;
          }
          /* 时间轴视图是一次成型的静态网格，没有滑动窗口可滚，直接挪锚点再重绘。
             步长分两种：周视图翻整周（= 窗口宽度 7，相邻周首尾相接）；三日 / 日视图
             按「天」翻一格 —— 三日视图早先是整窗翻 3 天，一按就跳过去三天，落点太跳，
             想看清楚中间发生了什么得来回找，所以改成一天一天走。
             锚点保留原来的「日」，所以翻页是一格一格地走，不会跑偏。 */
          if (this._calTabView !== "month" && this._calTabView !== "map") {
            const base =
              this._calTabAnchor instanceof Date ? this._calTabAnchor : new Date();
            const step =
              this._calTabView === "three"
                ? 1
                : this._calTimelineDays(base, this._calTabView).length;
            this._calTabAnchor = new Date(
              base.getFullYear(),
              base.getMonth(),
              base.getDate() + (act === "next" ? step : -step)
            );
            this._paintCalendarTab(container);
            return;
          }
          /* 月视图上 / 下月：平滑滚到相邻那一屏，滚停后的对齐回调会顺势挪月份 ——
             按钮和滚轮的体感因此完全一致 */
          const scroll = container.querySelector("#northCaltabScroll");
          if (scroll && scroll.clientHeight > 0) {
            scroll.scrollTo({
              top: scroll.clientHeight * (act === "next" ? 2 : 0),
              behavior: "smooth",
            });
          } else {
            const base = this._calMonthAnchor();
            this._calTabMonth = new Date(
              base.getFullYear(),
              base.getMonth() + (act === "next" ? 1 : -1),
              1
            );
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 表格视图的日期带：整条带子（含左边小箭头）只干一件事 —— 展开 / 收起这一天。
           它不挂 data-cal-id，所以不会走到下面的跳转分支；键盘回车也走这里。 */
        const tableToggle = e.target.closest && e.target.closest("[data-caltab-table-toggle]");
        if (tableToggle) {
          const key = tableToggle.dataset.caltabTableToggle;
          if (key) {
            if (!(this._calTabTableCollapsed instanceof Set)) {
              this._calTabTableCollapsed = new Set();
            }
            if (this._calTabTableCollapsed.has(key)) {
              this._calTabTableCollapsed.delete(key);
            } else {
              this._calTabTableCollapsed.add(key);
            }
            this._paintCalendarTab(container);
          }
          return;
        }
        /* 点记录条目 / 时间轴事件块 / 弹窗里的条目 → 跳到它所在的文档并高亮该块。
           放在 +N 徽标之前：+N 自己不带 data-cal-id，两者不冲突，
           但先判它语义更清楚（点条目是跳转，点 +N 是展开当天列表）。 */
        const item = e.target.closest && e.target.closest("[data-cal-id]");
        if (item && item.dataset.calId) {
          /* 点在任务复选框上不该跳文档 —— 上面那条分支已经拦住了，
             这里再兜一次，防的是方框被包进别的带 data-cal-id 的元素里。 */
          if (e.target.closest("[data-caltab-taskdone]")) return;
          /* 从弹窗里点出去的顺手把弹窗关掉，免得切回来还挡着 */
          if (item.closest(".north-caltab-modal")) {
            const modal = container.querySelector("#northCaltabModal");
            if (modal) modal.style.display = "none";
            this._calTabDayModalKey = "";
          }
          this._gotoCalItem(item.dataset.calId);
          return;
        }
        /* 只有点 +N 徽标才弹出当天全部记录。点格子本身不该有反应 —— 它只负责排版。 */
        const moreBtn = e.target.closest && e.target.closest(".north-caltab-more");
        if (!moreBtn) return;
        const day = moreBtn.closest("[data-caltab-day]");
        if (day && day.dataset.date) {
          this._openCalendarDayModal(container, day.dataset.date);
        }
      });
      /* 回顾条目是 div[role=button]：补上回车 / 空格的跳转。 */
      container.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const item = e.target.closest && e.target.closest("[data-review-item]");
        if (!item || !container.contains(item)) return;
        if (e.target.closest("[data-review-toggle],[data-review-open]")) return;
        e.preventDefault();
        const id = item.dataset.calId || "";
        if (id) this._gotoCalItem(id);
      });
      /* 右键记录 → 弹出「修改记录」窗。
         文档（id 带 cal_doc_ 前缀）没有可改的内容，忽略，交给浏览器的默认右键菜单。 */
      container.addEventListener("contextmenu", (e) => {
        const item = e.target.closest && e.target.closest("[data-cal-id]");
        if (!item || !item.dataset.calId) return;
        const id = item.dataset.calId;
        if (id.indexOf("lifelog_dock_") !== 0) return;
        const rec = (this._lifelogDockCache || []).find((r) => r && r.id === id);
        if (!rec) return;
        e.preventDefault();
        this._openCalEditModal(container, rec);
      });
    }

    /* 右键打开「修改记录」弹窗，用这条记录当前的时间 / 类型 / 内容预填。
       多行内容在属性里存的是 `<br>`，进 textarea 要换回 \n 才看到多行。 */
    _openCalEditModal(container, rec) {
      const modal = container.querySelector("#northCaltabEdit");
      if (!modal) return;
      const set = (key, val) => {
        const el = container.querySelector(`[data-cal-edit="${key}"]`);
        if (el) el.value = val == null ? "" : val;
      };
      set("time", rec.time);
      set("type", rec.type);
      set("content", this._brToNl(rec.content));
      this._calEditId = rec.id || "";
      modal.style.display = "";
      const contentEl = container.querySelector('[data-cal-edit="content"]');
      if (contentEl) contentEl.focus();
    }

    _closeCalEdit(container) {
      const modal = container.querySelector("#northCaltabEdit");
      if (modal) modal.style.display = "none";
      this._calEditId = "";
    }

    /* 保存修改：先改段落文本、再改块属性 —— 两处必须一致，
       否则日历（读属性）和文档正文（读文本）会各说各话。 */
    async _saveCalEdit(container) {
      const id = this._calEditId;
      if (!id) return;
      const raw = String(id).replace(/^lifelog_dock_/, "");
      if (!this._validId(raw)) {
        showMessage(`${NAME}：找不到对应的块`);
        return;
      }
      const val = (key) =>
        (container.querySelector(`[data-cal-edit="${key}"]`) || {}).value || "";
      /* 内容里按下的 Enter 是 \n —— 持久化时换成 <br>，否则 parseLine 的 `.+`
         不会跨换行，第二次保存就只剩第一行了。_nlToBr 把它变成单行字符串，
         存进属性 / 写进 markdown 都是「一行」，round-trip 稳定。 */
      const content = this._nlToBr(val("content").trim());
      const rawMd = `${val("time").trim()} ${val("type").trim()}：${content}`.trim();
      /* 复用同一套解析规则：格式不对直接拦下，顺带把 8:30 规范成 08:30 */
      const info = parseLine(rawMd);
      if (!info) {
        showMessage(`${NAME}：格式不对，应为「时间 类型：内容」，例如 08:30 工作：写周报`);
        return;
      }
      const md = `${info.time} ${info.type}：${info.content}`;
      /* 要保留的属性一并显式带上，不然保存后这条记录就丢了 date / created，
         日历就找不到它了。（实测 setBlockAttrs 是 merge，只写一个键不会动别的键；
         这里仍然整套写回去，两种语义下都稳，也省得以后内核改语义时炸掉。）
         跟插件里现成的 _tagBlock 走同一条路：先 getBlockAttrs 拿旧的，
         6 个 key 全写一遍（time/type/content 用新的，date 跟 rec 一致，
         created 从旧里取，没有就用块 ID 派生的创建时刻）。 */
      const rec = (this._lifelogDockCache || []).find((r) => r && r.id === id);
      let existing = {};
      try {
        const resp = await this._request("/api/attr/getBlockAttrs", { id: raw });
        existing = (resp && resp.data && typeof resp.data === "object") ? resp.data : {};
      } catch (e) {
        /* getBlockAttrs 失败时走空对象；下面 created 用块 ID 派生值兜底 */
      }
      const dateVal = (rec && rec.date) || existing[this._attr("date")] || "";
      /* updated 用这条记录自身的发生时刻（文档日期 + 记录时间），不用本机时钟：
         本机时钟在两台设备上必然不同，写进会同步的文档里，
         同步时就会把同一块判成「两边改成不同值」→ 整篇 Conflicted 文档。 */
      const stamp = recordStamp(dateVal, info.time);
      const saveBtn = container.querySelector("[data-cal-edit-save]");
      if (saveBtn) saveBtn.disabled = true;
      try {
        /* 冲突副本只读：先确认这条记录不在 (Conflicted ...) 文档里。
           副本是待合并的临时文件，继续往里写属性只会扩大分歧。 */
        if (await this._isConflictBlock(raw)) {
          this._closeCalEdit(container);
          showMessage(`${NAME}：这是同步冲突副本，只读，请先合并回原日记`);
          return;
        }
        await this._request("/api/block/updateBlock", {
          id: raw,
          dataType: "markdown",
          data: md,
        });
        await this._request("/api/attr/setBlockAttrs", {
          id: raw,
          attrs: {
            [this._attr("content")]: info.content,
            [this._attr("type")]: info.type,
            [this._attr("time")]: info.time,
            [this._attr("date")]: dateVal,
            [this._attr("created")]:
              String(existing[this._attr("created")] || "") ||
              idPrefixDateTime(raw) ||
              stamp,
            /* 算不出确定性时刻（日期缺失）时保留旧值，别写空 —— 空串等于删属性 */
            [this._attr("updated")]:
              stamp || String(existing[this._attr("updated")] || ""),
            /* 完成状态原样保留（同 _tagBlock 里那段说明）：
               编辑时间 / 类型 / 内容不该顺手把任务打回未完成。 */
            [this._attr(TASK_DONE_KEY)]: String(
              existing[this._attr(TASK_DONE_KEY)] == null
                ? ""
                : existing[this._attr(TASK_DONE_KEY)]
            ),
          },
        });
        /* 修改弹窗只改了这一条，但它前后邻居的间隔都可能跟着变 */
        this._scheduleIntervalSync(raw);
        this._closeCalEdit(container);
        showMessage(`${NAME}：已修改`);
        /* 文本和属性都变了：缓存作废，再重绘日历与 Dock */
        this._lifelogDockCache = null;
        this._lifelogDockCacheTime = 0;
        this._refreshCalendarTabs();
        this._refreshLifeLogDockContent(true);
      } catch (e) {
        showMessage(`${NAME}：修改失败：${e.message}`);
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    }

    /* ===================== 任务完成状态 ===================== */

    /* 点复选框：切换这条任务的完成状态，并**写进块属性**（custom-<前缀>-taskdone）。
       为什么不用内存里的一份 Set：那样一重启就丢，而且同一块在日历 / Dock /
       表格三个视图之间会对不上。写成块属性之后：
         · 重启、换设备（同步）都还在；
         · 主题 / 代码片段能直接按属性选样式；
         · 记录被移动 / 复制，状态跟着块走。

       写属性带上这一族的全量 —— 先 getBlockAttrs 拿全量，再把目标键改掉、
       整份写回去。（实测 setBlockAttrs 是 merge，只传一个键不会清掉别的键；
       这里仍然整套写回去，两种语义下都稳。）
       唯一例外是旧的 custom-*-interval：它是按邻条现算的派生值，默认已经
       不再写入；勾选任务时如果原样回写，就会把两端曾经算出的不同值再推一次。
       所以回写前把它剔掉 —— merge 语义下“不写”等于保持原样，不会删用户数据。
       清空时写空串而不是 delete：setBlockAttrs 对空值就是删属性，
       语义一致，也省得再引一个 removeBlockAttrs 接口。 */
    async _toggleTaskDone(container, blockId, done) {
      const raw = String(blockId || "").replace(/^lifelog_dock_/, "");
      if (!this._validId(raw)) {
        showMessage(`${NAME}：这条任务找不到对应的块`);
        return;
      }
      /* 冲突副本只读：勾选状态也要写块属性，同样不能落到副本上。 */
      if (await this._isConflictBlock(raw)) {
        showMessage(`${NAME}：这是同步冲突副本，只读，请先合并回原日记`);
        return;
      }
      const key = this._attr(TASK_DONE_KEY);
      let existing = {};
      try {
        const resp = await this._request("/api/attr/getBlockAttrs", { id: raw });
        existing = resp && resp.data && typeof resp.data === "object" ? resp.data : {};
      } catch (e) {
        showMessage(`${NAME}：读取块属性失败，稍后再试`);
        return;
      }
      /* 整份回写：除了完成状态，其余属性原样带上（见上面那段注释）。
         但旧间隔属性不再回写：它是派生值，不应借一次勾选重新参与同步。 */
      const attrs = Object.assign({}, existing, { [key]: done ? "1" : "" });
      delete attrs[this._attr(LIFELOG_INTERVAL_KEY)];
      /* 「上次更新」也用记录自身的发生时刻，不用本机时钟：
         完成状态是用户点出来的，两端本来就可能不一致（这是用户意图，理应同步），
         再叠一个「谁先点谁的时间戳」只会让冲突更容易发生。
         换成确定性值之后，两端算出来一样，不会因为这个键打起来。 */
      const stamp = recordStamp(
        existing[this._attr("date")],
        existing[this._attr("time")]
      );
      if (stamp) attrs[this._attr("updated")] = stamp;
      try {
        await this._request("/api/attr/setBlockAttrs", { id: raw, attrs });
      } catch (e) {
        showMessage(`${NAME}：保存完成状态失败：${e.message}`);
        return;
      }
      /* 缓存里那条就地改掉：等下一次查库之前，重绘出来的已经是新状态 ——
         不然会出现「点了变勾、界面一刷新又跳回未完成」。 */
      [this._lifelogDockCache, this._calDocsCache].forEach((list) => {
        if (!Array.isArray(list)) return;
        list.forEach((r) => {
          if (!r) return;
          const rid = String(r.id || "").replace(/^lifelog_dock_/, "");
          if (rid === raw) r.done = !!done;
        });
      });
      /* 重绘会把整个容器换掉，当天列表弹窗（如果正开着）会跟着消失。
         这里先记下当前开着的是哪一天，重绘后再把它重新打开 ——
         否则在弹窗里勾一条任务，弹窗当场被关掉，得再点一次 +N 才能接着勾。 */
      const openDay = this._calTabDayModalKey;
      this._paintCalendarTab(container);
      if (openDay) this._openCalendarDayModal(container, openDay);
      if (this._lifeLogDockEl) this._refreshLifeLogDockContent();
      /* 文档正文里那枚「已完成」胶囊是**纯 CSS**（靠块属性选择器），
         所以 DOM 上的属性得跟着更新，否则要等思源自己重渲染那一块才看得到。
         两种做法：整篇重建样式表（重，且会打断正在编辑的光标），
         或者只把这一个块的属性同步到 DOM 上（轻、精准）—— 取后者。 */
      this._syncTaskDoneAttrToDom(raw, done);
    }

    /* 把完成状态写进文档 DOM 上的那个段落块，让纯 CSS 的「已完成」胶囊立刻出现 / 消失。
       思源的块元素自带 data-node-id，属性名与块属性同名（custom-xxx-taskdone），
       所以直接 setAttribute / removeAttribute 即可 —— 不碰正文，不触发保存，
       内核下一次重渲染时也会从库里的属性重新写一遍，两边一致。 */
    _syncTaskDoneAttrToDom(blockId, done) {
      if (typeof document === "undefined") return;
      const key = this._attr(TASK_DONE_KEY);
      const nodes = document.querySelectorAll(
        `.protyle-wysiwyg [data-node-id="${cssAttrValue(blockId)}"]`
      );
      nodes.forEach((n) => {
        if (done) n.setAttribute(key, "1");
        else n.removeAttribute(key);
      });
    }

    /* 当前是不是移动端前端。
       移动端没有桌面那种「多标签页」：openTab 在那里不会真的把文档铺出来，
       表现就是点了「打开原文」没反应。移动端要用思源单独的
       openMobileFileById，所以这里先把前端类型判断收在一处。 */
    _isMobileFrontend() {
      try {
        const frontend = typeof getFrontend === "function" ? getFrontend() : "";
        if (frontend === "mobile" || frontend === "browser-mobile") return true;
        /* 官方明确返回桌面类型时直接相信它。不能只靠下面的 DOM 兜底：
           某些桌面布局（多窗口 / 自定义主题）也可能带 #sidebar 节点，
           误判成移动端后会把桌面端的 openTab 换成移动端编辑器。 */
        if (
          frontend === "desktop" ||
          frontend === "desktop-window" ||
          frontend === "browser-desktop"
        ) {
          return false;
        }
      } catch (e) {
        /* 老版本没有 getFrontend 时，继续看下面的兜底 */
      }
      try {
        if (typeof window !== "undefined" && window.siyuan) {
          /* window.siyuan.mobile 是思源移动端内核自己挂的，
             桌面端也有同名挂载点，不能单凭它判断。
             官方 isMobile() 用的就是 #sidebar 这个锚点；这里额外要求
             window.siyuan 已挂载，避免在非思源页面里误判。 */
          if (
            typeof document !== "undefined" &&
            document.getElementById("sidebar")
          ) {
            return true;
          }
        }
      } catch (e) {
        /* 非浏览器环境按桌面处理 */
      }
      return false;
    }

    /* 移动端的左右侧栏都是整屏覆盖层：默认 translateX(±100vw) 藏在屏幕外，
       打开时由思源给元素写一个内联 transform。插件面板里点「打开原文」后，
       文档其实已经在下面打开了，但侧栏还盖在最上层，看起来就像没反应。
       这里按思源自己的关闭方式做 DOM 兜底：清掉内联 transform，并在
       过渡结束后再藏遮罩。遮罩不能立刻藏 —— 侧栏还在做滑出动画，提前抽掉
       半透明黑底会闪一下；思源自己也是等 TIMEOUT_TRANSITION 之后才隐藏。 */
    _closeMobileSidePanels() {
      if (typeof document === "undefined") return;
      ["sidebar", "sidebarRight"].forEach((id) => {
        const panel = document.getElementById(id);
        if (panel && panel.style.transform) {
          panel.style.removeProperty("transform");
        }
      });
      const mask = document.querySelector(".side-mask");
      if (mask) {
        mask.style.opacity = "";
        if (this._mobileMaskTimer) clearTimeout(this._mobileMaskTimer);
        this._mobileMaskTimer = window.setTimeout(() => {
          /* 等待期间用户又拉开了侧栏：别再把它盖回去 */
          const reopened = ["sidebar", "sidebarRight"].some((id) => {
            const panel = document.getElementById(id);
            return !!(panel && panel.style.transform);
          });
          if (!reopened) mask.classList.add("fn__none");
          this._mobileMaskTimer = 0;
        }, 320);
      }
    }

    /* 移动端打开块。优先用 openMobileFileById：
       公共 API 返回 Promise<boolean>，能真实反映「打开成功 / 找不到块 / 打开失败」，
       失败后还能拿根文档 ID 再试一次。成功时它内部已经调用 closePanel()
       收起侧栏，这里只做一层延迟兜底。
       只有它不存在（很老的版本）才退回 openFileByURL —— 后者只要 URL 解析出块就
       同步返回 true，底层打开失败也拿不到信号，不能用来判断成功与否。 */
    _openMobileBlock(raw) {
      const mobileOpen =
        typeof openMobileFileById === "function"
          ? openMobileFileById
          : typeof window !== "undefined" &&
            window.siyuan &&
            typeof window.siyuan.openMobileFileById === "function"
          ? window.siyuan.openMobileFileById
          : null;
      const openByApi = (blockId) => {
        if (typeof mobileOpen !== "function") return Promise.resolve(false);
        try {
          const result = mobileOpen(
            this.app,
            blockId,
            ["cb-get-hl", "cb-get-context", "cb-get-rootscroll"],
            "start"
          );
          if (result && typeof result.then === "function") {
            return Promise.resolve(result)
              .then((ok) => {
                /* 公共 API 把内部 tabs 的 "success" / "invalid" / "failed" /
                   "cancelled" 统一折成布尔值；这里仍兼容旧版直接返回字符串的情况。
                   只有明确的成功（或旧版无返回值的 undefined）才算打开，
                   "cancelled" 表示用户中途取消，不能当成成功去收侧栏。 */
                if (ok === "success" || ok === true) return true;
                if (ok === undefined || ok === null) return true;
                return false;
              })
              .catch(() => false);
          }
          if (result === "success" || result === true) return Promise.resolve(true);
          /* 3.3.x 的 openMobileFileById 不返回值：视为已经发起打开 */
          if (result === undefined || result === null) return Promise.resolve(true);
          return Promise.resolve(false);
        } catch (e) {
          return Promise.resolve(false);
        }
      };
      const openByUrl = (blockId) => {
        if (
          typeof window === "undefined" ||
          typeof window.openFileByURL !== "function"
        ) {
          return false;
        }
        try {
          return window.openFileByURL(`siyuan://blocks/${blockId}`) === true;
        } catch (e) {
          return false;
        }
      };
      const tryOpen = async (blockId) => {
        const ok =
          typeof mobileOpen === "function"
            ? await openByApi(blockId)
            : openByUrl(blockId);
        if (ok) this._closeMobileSidePanels();
        return ok;
      };
      Promise.resolve()
        .then(() => tryOpen(raw))
        .then(async (ok) => {
          if (ok) return;
          /* 普通段落块在部分旧版本里需要传根文档 ID 才能打开，
             失败时查一次 root_id 再试，避免手机上点了没反应。 */
          const rootId = await this._rootIdOf(raw);
          if (!rootId || rootId === raw) {
            showMessage(`${NAME}：打开原文失败，请稍后再试`);
            return;
          }
          const retried = await tryOpen(rootId);
          if (!retried) {
            showMessage(`${NAME}：打开原文失败，请稍后再试`);
          }
        })
        .catch((e) => {
          showMessage(
            `${NAME}：打开原文失败：${e && e.message ? e.message : e}`
          );
        });
    }

    /* 打开某条数据对应的块（并高亮它）。
       记录的 id 带前缀，取真实块 ID 前先剥掉：
         lifelog 那套是 `lifelog_dock_<段落块ID>`，文档那套是 `cal_doc_<文档块ID>`。
       openTab 的 doc.id 文档块和普通块都收（官方 API 说明就是「文档或者块ID」）——
       传普通块 ID 会打开它所在的文档并把那块高亮出来，正是这里要的效果。 */
    _gotoCalItem(id) {
      const raw = String(id || "")
        .replace(/^lifelog_dock_/, "")
        .replace(/^cal_doc_/, "");
      if (!this._validId(raw)) {
        showMessage(`${NAME}：这条数据找不到对应的块`);
        return;
      }
      /* 移动端：openTab 不会打开文档，改走移动端专用的打开逻辑。 */
      if (this._isMobileFrontend()) {
        this._openMobileBlock(raw);
        return;
      }
      if (typeof openTab !== "function") {
        showMessage(`${NAME}：当前环境不支持打开标签页`);
        return;
      }
      openTab({ app: this.app, doc: { id: raw, action: ["cb-get-hl"] } });
    }

    /* 弹出某一天的全部记录（格子内只铺了前 4 条，这里给完整列表） */
    _openCalendarDayModal(container, dateKey) {
      const modal = container.querySelector("#northCaltabModal");
      if (!modal) return;
      const records = this._calTabRecordsByDate()[dateKey] || [];
      const parts = String(dateKey).split("-");
      const y = Number(parts[0]);
      const m = Number(parts[1]);
      const d = Number(parts[2]);
      const week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const wd = week[new Date(y, m - 1, d).getDay()] || "";

      const titleEl = modal.querySelector(".north-caltab-modal-title");
      const listEl = modal.querySelector(".north-caltab-modal-list");
      const unit = this._calUnit();
      if (titleEl) {
        titleEl.textContent = `${y}年${m}月${d}日 ${wd} · ${records.length} ${unit}`;
      }
      if (listEl) {
        listEl.innerHTML = records.length
          ? records
              .map((r) => {
                const c = this._calRecordColor(r);
                const isTask = this._isTaskRecord(r);
                const done = !!(r && r.done);
                return `<div class="north-caltab-modal-item${
                  isTask ? " is-task" : ""
                }${done ? " is-done" : ""}"${
                  c ? ` style="--tt-c:${c}"` : ""
                } data-cal-id="${escapeHtml(r.id || "")}">${
                  isTask
                    ? `<button class="north-caltab-taskbox" type="button" data-caltab-taskdone="${escapeHtml(
                        r.id || ""
                      )}" data-done="${done ? "1" : ""}" aria-pressed="${
                        done ? "true" : "false"
                      }" data-tip="${done ? "标记为未完成" : "标记为完成"}">${this._taskCheckSvg(
                        "north-caltab-taskicon",
                        14,
                        true,
                        done
                      )}</button>`
                    : ""
                }<span class="north-caltab-itemtext">${escapeHtml(
                  this._brToSpace(r.content)
                )}</span>${done ? this._taskDoneBadge() : ""}</div>`;
              })
              .join("")
          : `<div class="north-caltab-modal-empty">这一天还没有${unit.slice(1)}</div>`;
      }
      /* 记住当前开着的是哪一天：勾选任务会触发整页重绘，
         重绘后靠它把弹窗原样恢复（见 _toggleTaskDone）。 */
      this._calTabDayModalKey = dateKey;
      modal.style.display = "";
    }

    /* 绑定 Dock 日历区交互：展开与收起、切换月份、点击某天筛选。
       监听挂在容器上做事件委托，因此重渲染 innerHTML 后无需重新绑定。 */
    _bindLifeLogDockCalendar(root) {
      const strip = root.querySelector("#lifelog-dock-week-strip");
      if (!strip || strip._lifelogDockBound) return;
      strip._lifelogDockBound = true;
      strip.addEventListener("click", (e) => {
        const actBtn = e.target.closest("[data-cal-act]");
        if (actBtn) {
          const act = actBtn.dataset.calAct;
          /* 展开与收起做高度过渡；切换月份只是换内容，不需要动画 */
          let animate = false;
          if (act === "expand") {
            this._lifelogDockCalExpanded = true;
            this._lifelogDockCalAnchor = new Date();
            animate = true;
          } else if (act === "collapse") {
            this._lifelogDockCalExpanded = false;
            animate = true;
          } else {
            const base = this._lifelogDockCalAnchor instanceof Date ? this._lifelogDockCalAnchor : new Date();
            const step = act === "next" ? 1 : -1;
            this._lifelogDockCalAnchor = new Date(base.getFullYear(), base.getMonth() + step, 1);
          }
          this._renderLifeLogDockCalendar(root, animate);
          return;
        }
        const cell = e.target.closest(".north-lifelog-calendar-day-cell, .north-lifelog-cal-day");
        if (!cell) return;
        if (cell.classList.contains("selected")) {
          cell.classList.remove("selected");
          this._lifelogDockDateFilter = null;
        } else {
          strip
            .querySelectorAll(".north-lifelog-calendar-day-cell, .north-lifelog-cal-day")
            .forEach((c) => c.classList.remove("selected"));
          cell.classList.add("selected");
          this._lifelogDockDateFilter = cell.dataset.date;
        }
        const listEl = root.querySelector("#north-lifelog-dock-list");
        if (listEl && this._lifelogDockCache) {
          this._renderLifeLogDockList(listEl, this._lifelogDockCache);
        }
      });
    }

    /* ============================================================
     * Dock 悬浮提示（替代原生 title）
     * 原生 title 由浏览器绘制：样式与思源不搭、要等约 1 秒才出现、
     * 且无法跟随主题。这里改成事件委托 + 一个自绘气泡：
     *   - 元素只要带 data-tip 属性即可，日历重渲染 innerHTML 后无需重新绑定
     *   - 气泡挂到 body 上（fixed 定位）：日历在 Dock 顶部，若挂在 Dock 内，
     *     向上的气泡会被祖先容器的 overflow 裁掉
     * ============================================================ */
    _bindDockTooltip(root) {
      if (!root || root._lifelogTipBound) return;
      root._lifelogTipBound = true;
      /* 单例：Dock 重建时复用，避免留下孤儿节点 */
      let tip = document.querySelector(".north-lifelog-tip");
      if (!tip) {
        tip = document.createElement("div");
        tip.className = "north-lifelog-tip";
        document.body.appendChild(tip);
      }

      let timer = null;
      let owner = null; /* 当前持有气泡的元素，用于忽略格子内部的游走 */

      const hide = () => {
        clearTimeout(timer);
        timer = null;
        tip.classList.remove("is-visible");
      };
      const show = (target) => {
        const text = target.getAttribute("data-tip");
        const html = target.getAttribute("data-tip-html");
        if (!text && !html) return;
        clearTimeout(timer);
        /* 轻微延迟：快速划过一排日期格时不会连闪 */
        timer = setTimeout(() => {
          /* 富文本 tip（data-tip-html）走 innerHTML：两行打卡进度那种带标签药丸、
             数值加粗的排版；普通 tip 仍是纯文本单行。都是插件自己拼的串，无注入面。 */
          if (html) {
            tip.innerHTML = html;
            tip.classList.add("is-multiline");
          } else {
            tip.textContent = text;
            tip.classList.toggle("is-multiline", text.indexOf("\n") >= 0);
          }
          tip.classList.add("is-visible");
          this._placeTooltip(tip, target);
        }, 90);
      };

      /* data-tip（纯文本）与 data-tip-html（富文本）两种属性都能触发气泡 */
      root.addEventListener("mouseover", (e) => {
        const target =
          e.target.closest &&
          e.target.closest("[data-tip],[data-tip-html]");
        if (!target || !root.contains(target)) {
          if (owner) {
            owner = null;
            hide();
          }
          return;
        }
        if (target === owner) return; /* 同一格内部移动，保持不动 */
        owner = target;
        show(target);
      });
      root.addEventListener("mouseout", (e) => {
        const target =
          e.target.closest &&
          e.target.closest("[data-tip],[data-tip-html]");
        if (!target) return;
        const next = e.relatedTarget;
        /* 在同一个格子内部移动（div → span）不算离开 */
        if (next && target.contains(next)) return;
        if (target === owner) owner = null;
        hide();
      });
      /* 滚动或点击后目标可能移位，直接收起 */
      root.addEventListener("scroll", hide, true);
      root.addEventListener("click", hide, true);
      window.addEventListener("resize", hide);
    }

    /* 移除气泡节点（Dock 销毁时调用），避免下次加载残留旧节点 */
    _destroyDockTooltip() {
      const tip = document.querySelector(".north-lifelog-tip");
      if (tip && tip.parentNode) tip.parentNode.removeChild(tip);
    }

    /* 把气泡摆到目标元素上方并水平居中（视口坐标，配合 fixed 定位）：
       顶部空间不够时翻到下方，水平方向夹在视口内，避免贴边被裁。 */
    _placeTooltip(tip, target) {
      const r = target.getBoundingClientRect();
      const tw = tip.offsetWidth;
      const th = tip.offsetHeight;
      let top = r.top - th - 8;
      if (top < 4) top = r.bottom + 8;
      let left = r.left + r.width / 2 - tw / 2;
      const maxLeft = window.innerWidth - tw - 8;
      left = Math.max(8, Math.min(left, maxLeft));
      tip.style.top = `${Math.round(top)}px`;
      tip.style.left = `${Math.round(left)}px`;
    }

    /* 按当前「时间计算模式」给每条记录算展示用的区间与「持续」。
       返回 perRecord：记录 id → { range, durText }；carries：日期 → 次日开头的跨天延续段。
       end（结束模式，默认）：节点时间为结束时间 —— 区间从同日上一条起到当前为止，
       持续 = 当前 − 上一条；当天最早的一条前面没有同日记录，只显示自己的时间。
       start（开始模式）：节点时间为开始时间 —— 区间从当前起到下一条开始，
       持续 = 下一条 − 当前；下一条在次日时按天拆成两段：当天算到 24:00、
       摆在当天最后一条上，00:00 起的余下一段挂到次日时间轴开头。
       时间解析不出 / 时长非正的记录一律不编区间，只显示原时间文本。

       类型口径（_typeStatRole）与 _resolveDayRanges 同一套规矩：
       「只记录」整条退出统计链（邻居直接接再上一条）、「起点」是断点
       （穿过它的那一段不算）。这里跟那份唯一的差别是本函数按**跨天**排，
       所以断点也照样跨天生效。 */
    _lifelogTimelineParts(records) {
      const perRecord = new Map();
      const carries = new Map();
      const toMin = (t) => {
        const m = String(t == null ? "" : t).match(/(\d{1,2}):(\d{2})/);
        if (!m) return null;
        const h = Number(m[1]);
        const mi = Number(m[2]);
        if (!(h >= 0 && h <= 23) || !(mi >= 0 && mi <= 59)) return null;
        return h * 60 + mi;
      };
      const fmtDur = (min) => {
        const h = Math.floor(min / 60);
        const mm = min % 60;
        return h > 0 ? `${h}时${mm}分` : `${mm}分`;
      };
      const mode = this._timeCalcMode();
      /* 时间轴统一按时间正序排：日期升序、同日内分钟升序 */
      const list = (records || [])
        .map((r) => ({ rec: r, min: toMin(r && r.time) }))
        .filter((x) => x.rec && x.rec.date && x.min !== null)
        .sort((a, b) => a.rec.date.localeCompare(b.rec.date) || a.min - b.min);
      /* 类型口径：先摘掉「只记录」的那几条，邻居只在剩下的链上找 */
      const roles = list.map((x) => this._typeStatRole(x.rec && x.rec.type));
      const chain = [];
      roles.forEach((r, i) => {
        if (r !== "off") chain.push(i);
      });
      if (mode === "start") {
        for (let k = 0; k < chain.length; k++) {
          const cur = list[chain[k]];
          const ni = k + 1 < chain.length ? chain[k + 1] : -1;
          /* 链上最晚的一条后面没有「下一条」，无法成段 */
          if (ni < 0) continue;
          /* 下一条是「起点」：这一段被断点截掉，本条只显示自己的时间 */
          if (roles[ni] === "anchor") continue;
          const next = list[ni];
          let endMin = next.min;
          let endText = next.rec.time;
          if (next.rec.date !== cur.rec.date) {
            /* 跨天：当天只算到 24:00，00:00 起的余下一段挂到次日开头 */
            endMin = 24 * 60;
            endText = "24:00";
          }
          const dur = endMin - cur.min;
          if (dur > 0) {
            perRecord.set(cur.rec.id, {
              range: `${cur.rec.time} - ${endText}`,
              durText: fmtDur(dur),
            });
          }
          if (next.rec.date !== cur.rec.date && next.min > 0) {
            carries.set(next.rec.date, {
              range: `00:00 - ${next.rec.time}`,
              durText: fmtDur(next.min),
              fromDate: cur.rec.date,
              fromTime: cur.rec.time,
            });
          }
        }
      } else {
        for (let k = 1; k < chain.length; k++) {
          const cur = list[chain[k]];
          const prev = list[chain[k - 1]];
          /* 只认同日上一条：隔夜的时长挂到次日第一条会横跨一整晚，不硬接 */
          if (prev.rec.date !== cur.rec.date) continue;
          /* 本条是「起点」：跨过它的那一段（前一条 → 本条）不算 */
          if (roles[chain[k]] === "anchor") continue;
          const dur = cur.min - prev.min;
          if (dur <= 0) continue;
          perRecord.set(cur.rec.id, {
            range: `${prev.rec.time} - ${cur.rec.time}`,
            durText: fmtDur(dur),
          });
        }
      }
      return { perRecord, carries };
    }

    /* 渲染 Dock 时间轴列表（复刻轻语时间轴样式） */
    _renderLifeLogDockList(listEl, records) {
      if (!listEl) return;
      /* 区间与「持续」先在完整记录上算好，再按日期筛选 ——
         开始模式里「当天最后一条」的时长要接到次日第一条上，先筛就没有「次日」了 */
      const parts = this._lifelogTimelineParts(records || []);
      let data = records || [];
      if (this._lifelogDockDateFilter) {
        data = data.filter((r) => r.date === this._lifelogDockDateFilter);
      }
      if (!data || data.length === 0) {
        listEl.innerHTML = '<div class="north-lifelog-timeline-empty">暂无记录，点击右下角 + 开始记录</div>';
        return;
      }
      const esc = (s) =>
        String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      /* 按日期分组，同组按时间倒序 */
      const groups = {};
      data.forEach((r) => {
        if (!groups[r.date]) groups[r.date] = [];
        groups[r.date].push(r);
      });
      Object.values(groups).forEach((arr) => arr.sort((a, b) => b.time.localeCompare(a.time)));
      const sortedDates = Object.keys(groups).sort((a, b) => b.localeCompare(a));
      /* 跨天延续行（仅开始模式会有）：延续昨日最后一条记录、落在这一天里的部分 */
      const carryHtml = (carry) => {
        const rangeHtml = `${carry.range}<span class="north-lifelog-timeline-duration">持续：${carry.durText}</span>`;
        return `<div class="north-lifelog-timeline-item north-lifelog-timeline-item--carry">
                    <div class="north-lifelog-timeline-left">
                        <span class="north-lifelog-timeline-time">00:00</span>
                    </div>
                    <div class="north-lifelog-timeline-axis">
                        <div class="north-lifelog-timeline-marker"></div>
                    </div>
                    <div class="north-lifelog-timeline-card">
                        <div class="north-lifelog-timeline-range">${rangeHtml}</div>
                        <div class="north-lifelog-timeline-content">延续 ${esc(carry.fromDate)} ${esc(carry.fromTime)} 起的记录</div>
                    </div>
                </div>`;
      };
      let html = "";
      sortedDates.forEach((date) => {
        const items = groups[date];
        const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
        const dt = new Date((date || "") + "T00:00:00");
        const dayLabel = isNaN(dt.getTime()) ? "" : " " + weekdays[dt.getDay()];
        html += `<div class="north-lifelog-date-group">${date}${dayLabel}</div>`;
        const carry = parts.carries.get(date);
        if (carry) html += carryHtml(carry);
        items.forEach((item) => {
          const info = parts.perRecord.get(item.id);
          const rangeStr = info && info.range ? info.range : item.time;
          const durationStr = info ? info.durText : "";
          const rangeHtml = `${rangeStr}${durationStr ? `<span class="north-lifelog-timeline-duration">持续：${durationStr}</span>` : ""}`;
          const typeColor = this._dockTypeColor(item.type);
          const typeStyle = typeColor ? ` style="color:${typeColor}"` : "";
          const typeDiv = item.type
            ? `<div class="north-lifelog-timeline-type"${typeStyle}>${esc(item.type)}</div>`
            : "";
          html += `<div class="north-lifelog-timeline-item" data-id="${esc(item.id)}" data-type="${esc(item.type)}">
                    <div class="north-lifelog-timeline-left">
                        <span class="north-lifelog-timeline-time">${item.time}</span>
                    </div>
                    <div class="north-lifelog-timeline-axis">
                        <div class="north-lifelog-timeline-marker"${typeColor ? ' style="--lifelog-timeline-color:' + typeColor + '"' : ""}></div>
                    </div>
                    <div class="north-lifelog-timeline-card">
                        <div class="north-lifelog-timeline-range">${rangeHtml}</div>
                        ${typeDiv}
                        <div class="north-lifelog-timeline-content">${esc(item.content)}</div>
                    </div>
                </div>`;
        });
      });
      listEl.innerHTML = html;
    }

    /* 渲染 Dock「清单」视图。
       定位：记录视图是卡片式、一条占三四行；统计视图是聚合数字；
       清单视图夹在中间 —— 一天压成若干薄行（时间 / 类型 / 内容 / 间隔），
       顶上给一句当日小结和一条 24 小时分布条，用来「一眼扫完一天」。
       数据全部来自 _lifelogDockCache，不另查库；间隔口径复用
       _lifelogTimelineParts()，与记录视图、时间轴、表格完全一致。 */
    _renderLifeLogDockListView() {
      const root = this._lifeLogDockEl;
      if (!root) return;
      const box = root.querySelector("#north-lifelog-dock-listview");
      if (!box) return;
      /* 缓存还没到（刚开插件就切过来）：先把加载态摆上，再拉一次数据，
         数据回来后 _refreshLifeLogDockContent 会回头重画本视图。 */
      const records = Array.isArray(this._lifelogDockCache) ? this._lifelogDockCache : null;
      if (!records) {
        box.innerHTML = '<div class="north-lifelog-lv-empty">加载中…</div>';
        this._refreshLifeLogDockContent();
        return;
      }
      if (!records.length) {
        box.innerHTML = '<div class="north-lifelog-lv-empty">还没有记录，点击右下角 + 开始记录</div>';
        return;
      }
      const esc = (s) =>
        String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      const toMin = (t) => {
        const m = String(t == null ? "" : t).match(/(\d{1,2}):(\d{2})/);
        if (!m) return null;
        const h = Number(m[1]);
        const mi = Number(m[2]);
        if (!(h >= 0 && h <= 23) || !(mi >= 0 && mi <= 59)) return null;
        return h * 60 + mi;
      };
      const fmtDur = (min) => {
        const h = Math.floor(min / 60);
        const mm = min % 60;
        return h > 0 ? `${h}时${mm}分` : `${mm}分`;
      };
      const colorOf = (t) => this._dockTypeColor(t) || "";
      const parts = this._lifelogTimelineParts(records);
      const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

      /* 按日期分组：日期倒序、日内时间倒序。
         跟记录视图保持同一个方向 —— 侧栏很窄，最新的那条必须在最上面，
         否则每次都要先滚到底。 */
      const groups = new Map();
      records.forEach((r) => {
        if (!r || !r.date) return;
        if (!groups.has(r.date)) groups.set(r.date, []);
        groups.get(r.date).push(r);
      });
      const dates = Array.from(groups.keys()).sort((a, b) => b.localeCompare(a));

      let html = "";
      dates.forEach((date) => {
        const items = groups
          .get(date)
          .slice()
          .sort((a, b) => String(b.time || "").localeCompare(String(a.time || "")));
        const mins = items.map((r) => toMin(r.time)).filter((m) => m !== null);
        /* 当日跨度：最早一条到最晚一条。少于两条就没有跨度可言，不显示这一项。
           展示用「历时」而不是「跨度」—— 跨度偏术语，历时是「从第一条记到最后一条，
           中间一共经历多久」，日常说法，也正好说明这个数不是各段时长之和。 */
        const span = mins.length > 1 ? Math.max.apply(null, mins) - Math.min.apply(null, mins) : 0;

        /* 类型小结：出现次数前 4 的类型，替代参考图里「高 / 中 / 低 / 打卡」那排计数。
           轻迹没有难度分级，能一眼看出的就是「这天都记了些什么、各几条」。 */
        const count = new Map();
        items.forEach((r) => {
          const t = (r.type || "").trim();
          if (t) count.set(t, (count.get(t) || 0) + 1);
        });
        const top = Array.from(count.entries())
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, 4);

        const dt = new Date(date + "T00:00:00");
        const dayLabel = isNaN(dt.getTime()) ? "" : " " + weekdays[dt.getDay()];

        /* 24 小时分布条：一段记录从它自己的时间画到下一条的时间，
           最后一条给一个 20 分钟的可见宽度（否则末段只有 1px 宽，等于看不见）。 */
        const asc = items.slice().sort((a, b) => String(a.time || "").localeCompare(String(b.time || "")));
        const segs = [];
        asc.forEach((r, i) => {
          const s = toMin(r.time);
          if (s === null) return;
          const next = i + 1 < asc.length ? toMin(asc[i + 1].time) : null;
          const e = Math.min(next !== null && next > s ? next : s + 20, 24 * 60);
          const c = colorOf(r.type) || "var(--b3-theme-primary)";
          segs.push(
            `<i style="left:${((s / 1440) * 100).toFixed(2)}%;width:${Math.max(
              0.6,
              ((e - s) / 1440) * 100
            ).toFixed(2)}%;background:${c}"></i>`
          );
        });

        /* 一天默认折叠成一行摘要（日期 + 条数 + 历时），点开才铺开当天的
           类型小结、24 小时条和逐条清单 —— 不折叠时几十条记录会把
           其它日期全挤到屏幕外，翻起来很费劲。 */
        const expanded = this._dockListExpanded.has(date);
        html += `<div class="north-lifelog-lv-day${
          expanded ? " is-expanded" : " is-collapsed"
        }" data-lv-day="${esc(date)}">
            <div class="north-lifelog-lv-head" role="button" tabindex="0" data-lv-toggle="${esc(
              date
            )}" aria-expanded="${expanded ? "true" : "false"}" data-tip="${
              expanded ? "收起这一天" : "展开这一天"
            }">
                <span class="north-lifelog-lv-date">${esc(date)}<span class="north-lifelog-lv-week">${dayLabel}</span></span>
                <span class="north-lifelog-lv-headright">
                    <span class="north-lifelog-lv-sum">${items.length} 条${
                      span > 0 ? ` · 历时 ${fmtDur(span)}` : ""
                    }</span>
                    <svg class="north-lifelog-lv-chev" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </span>
            </div>
            <div class="north-lifelog-lv-daybody">
            ${
              top.length
                ? `<div class="north-lifelog-lv-legend">${top
                    .map(
                      ([t, n]) =>
                        `<span class="north-lifelog-lv-chip"><i style="background:${
                          colorOf(t) || "var(--b3-theme-primary)"
                        }"></i>${esc(t)}<b>${n}</b></span>`
                    )
                    .join("")}</div>`
                : ""
            }
            <div class="north-lifelog-lv-bar">
                <div class="north-lifelog-lv-track">${segs.join("")}</div>
                <div class="north-lifelog-lv-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
            </div>
            <div class="north-lifelog-lv-rows">${items
              .map((r) => {
                const info = parts.perRecord.get(r.id);
                const durText = info ? info.durText : "";
                const c = colorOf(r.type);
                return `<div class="north-lifelog-lv-row" data-id="${esc(r.id)}">
                    <span class="north-lifelog-lv-time">${esc(r.time)}</span>
                    <span class="north-lifelog-lv-rail"><i style="--lv-c:${c || "var(--b3-theme-primary)"}"></i></span>
                    <span class="north-lifelog-lv-main">
                        <span class="north-lifelog-lv-body">${
                          r.type ? `<span class="north-lifelog-lv-type"${c ? ` style="color:${c}"` : ""}>${esc(r.type)}</span>` : ""
                        }<span class="north-lifelog-lv-text">${esc(r.content)}</span></span>
                        ${
                          durText
                            ? `<span class="north-lifelog-lv-dur"><svg viewBox="0 0 24 24" fill="currentColor" width="10" height="10"><use xlink:href="#iconClock"></use></svg>${durText}</span>`
                            : ""
                        }
                    </span>
                </div>`;
              })
              .join("")}</div>
            </div>
        </div>`;
      });
      box.innerHTML = html;
      this._bindLifeLogDockList(box);
    }

    /* 侧栏清单视图：点日期标题行折叠 / 展开这一天。
       只切 DOM 上的 class，不整页重绘 —— 重绘会把滚动位置带回顶部，
       在清单里翻到一半再点开某天就会"跳一下"。 */
    _bindLifeLogDockList(box) {
      if (!box || box._dockListBound) return;
      box._dockListBound = true;
      const toggle = (dateKey) => {
        if (!dateKey) return;
        if (this._dockListExpanded.has(dateKey)) this._dockListExpanded.delete(dateKey);
        else this._dockListExpanded.add(dateKey);
        const day = box.querySelector(
          `[data-lv-day="${String(dateKey).replace(/"/g, '\\"')}"]`
        );
        if (!day) return;
        const expanded = this._dockListExpanded.has(dateKey);
        day.classList.toggle("is-expanded", expanded);
        day.classList.toggle("is-collapsed", !expanded);
        const head = day.querySelector("[data-lv-toggle]");
        if (head) {
          head.setAttribute("aria-expanded", expanded ? "true" : "false");
          head.setAttribute("data-tip", expanded ? "收起这一天" : "展开这一天");
        }
      };
      box.addEventListener("click", (e) => {
        const head = e.target.closest && e.target.closest("[data-lv-toggle]");
        if (!head || !box.contains(head)) return;
        e.preventDefault();
        toggle(head.dataset.lvToggle);
      });
      /* 标题行是 div[role=button]，补上回车 / 空格，键盘也能开合。 */
      box.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const head = e.target.closest && e.target.closest("[data-lv-toggle]");
        if (!head || !box.contains(head)) return;
        e.preventDefault();
        toggle(head.dataset.lvToggle);
      });
    }

    /* 悬浮添加按钮：取可选类型。显示方式由设置里的「添加记录时的类型列表」决定
       （data.pickTypeMode，三选一）：
         used   —— 仅用过的类型（默认，旧版行为）：只列记录里出现过的类型（按名称排序）；
                   一条记录都没有（含缓存还没加载完）时退回配置里的全部类型（同样按名称排序
                   去重）。返回单段并带 flat:true —— 打开面板时走旧版的扁平芯片样式，不画分组标题。
         config —— 仅配置类型：按 typeGroups 的分组顺序、组内顺序铺出全部配置类型，
                   不补充记录里的其他类型。
         all    —— 全部类型：配置全量 + 记录补充。配置类型照 config 分组铺出；
                   记录里出现过、但还没写进类型管理的类型按出现次数从多到少补充为最后一段。
       配置段公共规则（config / all）：
         1. 去首尾空白；同名类型只在首次出现的位置保留一次（与颜色、统计口径
            「按首次出现算」的取法一致）；
         2. 空分组（新建了分组还没加类型）不占一段，免得面板里留一个空标题；
         3. 两处都没东西（类型管理里删空了且没有记录）才返回空数组，
            由调用方退回「记录」兜底。 */
    _dockPickTypeSections() {
      const mode = this._pickTypeMode();
      /* 记录里的类型计数：used 档直接当名单，all 档当「未配置类型的补充」，config 档不用 */
      const count = new Map();
      const cached = this._lifelogDockCache;
      if (Array.isArray(cached)) {
        cached.forEach((r) => {
          const name = ((r && r.type) || "").trim();
          if (!name) return;
          count.set(name, (count.get(name) || 0) + 1);
        });
      }
      /* —— used：只列记录里出现过的类型（旧版行为）；没有记录时退回配置里的全部类型 —— */
      if (mode === "used") {
        let names = Array.from(count.keys()).sort();
        if (!names.length) {
          const set = new Set();
          (this.data.typeGroups || []).forEach((g) => {
            if (!g) return;
            (g.items || []).forEach((i) => {
              const name = ((i && i.name) || "").trim();
              if (name) set.add(name);
            });
          });
          names = Array.from(set).sort();
        }
        if (!names.length) return [];
        return [
          {
            title: "",
            desc: "",
            types: names,
            extra: false,
            flat: true,
          },
        ];
      }
      /* —— config / all：配置类型按分组铺出 —— */
      const seen = new Set();
      const sections = [];
      (this.data.typeGroups || []).forEach((g) => {
        if (!g) return;
        const types = [];
        (g.items || []).forEach((i) => {
          const name = ((i && i.name) || "").trim();
          if (!name || seen.has(name)) return;
          seen.add(name);
          types.push(name);
        });
        if (!types.length) return;
        sections.push({
          title: ((g && g.name) || "").trim(),
          desc: ((g && g.desc) || "").trim(),
          types,
          extra: false,
        });
      });
      /* —— all：把记录里出现过、但类型管理里还没有的名字补充为最后一段 —— */
      if (mode === "all") {
        const extras = Array.from(count.keys())
          .filter((name) => !seen.has(name))
          .sort(
            (a, b) =>
              (count.get(b) || 0) - (count.get(a) || 0) || a.localeCompare(b, "zh")
          );
        if (extras.length) {
          sections.push({
            title: "记录中的其他类型",
            desc: "出现在记录里、但还没加入类型管理的类型；可在「设置 → 类型管理」里添加",
            types: extras,
            extra: true,
          });
        }
      }
      return sections;
    }

    /* 扁平化的可选类型名单（保持上面的分组顺序）：给不关心分组的调用方用 */
    _dockPickTypes() {
      const all = [];
      this._dockPickTypeSections().forEach((section) => {
        section.types.forEach((name) => all.push(name));
      });
      return all;
    }

    /* Dock 悬浮添加按钮点击（与轻语同款逻辑） */
    _bindLifeLogDockFabClick(root) {
      const fab = root.querySelector("#lifelogDockFab");
      if (!fab || fab._dockFabBound) return;
      fab._dockFabBound = true;

      const pickOverlay = root.querySelector("#lifelogDockPickOverlay");
      const pickTypes = root.querySelector("#lifelogDockPickTypes");
      const pickPanel = root.querySelector("#lifelogDockPickPanel");
      const pickClose = root.querySelector("#lifelogDockPickClose");
      const modal = root.querySelector("#lifelogDockInputModal");
      const modalBack = root.querySelector("#lifelogDockInputModalBack");
      const modalCancel = root.querySelector("#lifelogDockInputModalCancel");
      const modalSubmit = root.querySelector("#lifelogDockInputModalSubmit");
      const modalType = root.querySelector("#lifelogDockInputModalType");
      const modalTime = root.querySelector("#lifelogDockInputModalTime");
      const modalTextarea = root.querySelector("#lifelogDockInputModalTextarea");

      let _selType = "";

      const escHtml = (s) =>
        String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

      const openPick = () => {
        const sections = this._dockPickTypeSections();
        if (sections.length === 0) {
          _selType = "记录";
          openInput();
          return;
        }
        const chipHtml = (typeName, extra) => {
          const color = this._dockTypeColor(typeName) || "";
          return `<button type="button" class="north-lifelog-pick-type-chip" style="color:${color}"${
            extra ? ' title="只出现在记录里，还没加入类型管理"' : ""
          }>${escHtml(typeName)}</button>`;
        };
        /* flat：旧版样式 —— 不画分组标题、不套分组壳子，只有一排芯片（「仅用过的类型」档，
           也是默认档）。分组标题 + 芯片流的新样式只给「仅配置类型 / 全部类型」两档用。 */
        const flat = sections.length === 1 && !!sections[0].flat;
        if (pickPanel) pickPanel.classList.toggle("is-flat", flat);
        pickTypes.innerHTML = flat
          ? sections[0].types.map((t) => chipHtml(t, false)).join("")
          : sections
              .map((section) => {
                /* 分组标题：有名字才画；颜色点借组内第一个类型的颜色（经主题亮度钳制，
                   与芯片同源）。没名字的分组（用户新建分组后还没起名）只铺芯片。 */
                const title = section.title
                  ? `<div class="north-lifelog-pick-group-title"${
                      section.desc ? ` title="${escHtml(section.desc)}"` : ""
                    }><i class="north-lifelog-pick-group-dot" style="color:${
                      this._dockTypeColor(section.types[0]) || "var(--b3-theme-primary)"
                    }"></i><span>${escHtml(section.title)}</span></div>`
                  : "";
                const chips = section.types
                  .map((t) => chipHtml(t, !!section.extra))
                  .join("");
                return `<div class="north-lifelog-pick-group${section.extra ? " is-extra" : ""}">${title}<div class="north-lifelog-pick-chips">${chips}</div></div>`;
              })
              .join("");
        /* 每次打开都从第一段开始看：上次翻到底后滚动位置会留在列表容器上 */
        pickTypes.scrollTop = 0;
        if (flat && pickPanel) pickPanel.scrollTop = 0;
        pickTypes.querySelectorAll(".north-lifelog-pick-type-chip").forEach((btn) => {
          btn.addEventListener("click", () => {
            _selType = btn.textContent;
            closePick();
            openInput();
          });
        });
        pickOverlay.style.display = "";
      };

      const closePick = () => {
        pickOverlay.style.display = "none";
      };

      const openInput = () => {
        const now = new Date();
        modalType.textContent = _selType || "记录";
        modalTime.textContent =
          String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
        modalTextarea.value = "";
        modal.style.display = "";
        setTimeout(() => {
          try {
            modalTextarea.focus();
          } catch (e) {}
        }, 100);
      };

      const closeInput = () => {
        modal.style.display = "none";
        modalTextarea.value = "";
        _selType = "";
      };
      const backToPick = () => {
        modal.style.display = "none";
        modalTextarea.value = "";
        _selType = "";
        openPick();
      };
      const closeAll = () => {
        modal.style.display = "none";
        pickOverlay.style.display = "none";
        modalTextarea.value = "";
        _selType = "";
      };

      const submit = async () => {
        const content = modalTextarea.value.trim();
        if (!content) return;
        modalSubmit.disabled = true;
        modalSubmit.textContent = "记录中…";
        try {
          const now = new Date();
          const hh = String(now.getHours()).padStart(2, "0");
          const mm = String(now.getMinutes()).padStart(2, "0");
          const type = _selType || "记录";
          const md = `${hh}:${mm} ${type}：${content}`;
          const info = parseLine(md);
          /* 选目标文档：记录范围放开且当前文档在范围内时写当前文档，
             否则写目标日期的日记（失败原因由 _ensureDailyNote 内部提示） */
          const target = await this._pickRecordTarget();
          if (!target) return;
          /* 追加内容块 */
          const appendResp = await this._request("/api/block/appendBlock", {
            dataType: "markdown",
            data: md,
            parentID: target.docId,
          });
          /* 定位刚追加的段落并立即打标，保证 Dock 列表中马上可见 */
          const blockId = await this._locateAppendedBlock(
            target.docId,
            md,
            appendResp
          );
          if (blockId && info) {
            await this._serial(target.docId, () =>
              this._tagBlock(blockId, info, target.date)
            );
            /* 新记录落库后同步间隔属性（自己 + 邻居的间隔都可能变） */
            this._scheduleIntervalSync(target.docId);
          }
          closeAll();
          showMessage(`${NAME}：已记录`);
          /* 留点时间等思源把新块的属性索引好，再让列表与日历一起刷新 */
          setTimeout(() => this._notifyRecordsChanged(), 500);
        } catch (e) {
          showMessage(`${NAME}：写入失败：${e.message}`);
        } finally {
          modalSubmit.disabled = false;
          modalSubmit.textContent = "记录";
        }
      };

      /* 事件绑定 */
      fab.addEventListener("click", () => openPick());
      pickClose.addEventListener("click", closeAll);
      pickOverlay.querySelector(".north-lifelog-pick-bg").addEventListener("click", closeAll);
      if (modalBack) modalBack.addEventListener("click", backToPick);
      modalCancel.addEventListener("click", closeAll);
      modal.querySelector(".north-lifelog-input-modal-bg").addEventListener("click", closeAll);
      modalSubmit.addEventListener("click", submit);
      modalTextarea.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          submit();
        }
      });
    }

    /* 定位刚追加的块 ID：优先从 append 返回结构解析，失败则按内容 SQL 回查 */
    async _locateAppendedBlock(docId, md, appendResp) {
      try {
        const ops = Array.isArray(appendResp && appendResp.data) ? appendResp.data : [];
        for (const item of ops) {
          const doOps = Array.isArray(item && item.doOperations) ? item.doOperations : [];
          for (const op of doOps) {
            if (op && op.id && this._validId(op.id)) return op.id;
          }
          if (item && item.id && this._validId(item.id)) return item.id;
        }
      } catch (e) {}
      try {
        const safeDoc = String(docId).replace(/[^0-9a-z-]/gi, "");
        const safeMd = String(md || "").replace(/'/g, "''");
        const sql = `SELECT id FROM blocks WHERE root_id = '${safeDoc}' AND type = 'p' AND content = '${safeMd}' ORDER BY updated DESC LIMIT 1`;
        const resp = await this._request("/api/query/sql", { stmt: sql });
        if (resp.code === 0 && resp.data && resp.data[0] && this._validId(resp.data[0].id)) {
          return resp.data[0].id;
        }
      } catch (e) {}
      return "";
    }

    /* ============================================================
     * LifeLog Dock · 统计视图（参考轻语 renderLifeLogStats）
     * ============================================================ */

    /* 计算周期范围与每日条数（依据 period + anchor） */
    _computeLifeLogDockPeriod(period, anchor) {
      const a = new Date(anchor || new Date());
      const formatKey = (d) =>
        d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      let start, end, label, bars = [];
      if (period === "day") {
        start = new Date(a.getFullYear(), a.getMonth(), a.getDate(), 0, 0, 0, 0);
        end = new Date(a.getFullYear(), a.getMonth(), a.getDate(), 23, 59, 59, 999);
        bars.push({ key: formatKey(a), label: "今天", date: new Date(a) });
        label = `${a.getFullYear()}年${a.getMonth() + 1}月${a.getDate()}日`;
      } else if (period === "week") {
        const dow = a.getDay();
        const off = dow === 0 ? -6 : 1 - dow;
        start = new Date(a);
        start.setDate(a.getDate() + off);
        start.setHours(0, 0, 0, 0);
        end = new Date(start);
        end.setDate(start.getDate() + 6);
        end.setHours(23, 59, 59, 999);
        const dayLabels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
        for (let i = 0; i < 7; i++) {
          const d = new Date(start);
          d.setDate(start.getDate() + i);
          bars.push({ key: formatKey(d), label: dayLabels[i], date: d });
        }
        label = `${start.getFullYear()}年${start.getMonth() + 1}月${start.getDate()}日 ~ ${end.getMonth() + 1}月${end.getDate()}日`;
      } else if (period === "month") {
        start = new Date(a.getFullYear(), a.getMonth(), 1, 0, 0, 0, 0);
        end = new Date(a.getFullYear(), a.getMonth() + 1, 0, 23, 59, 59, 999);
        const daysInMonth = end.getDate();
        for (let i = 1; i <= daysInMonth; i++) {
          const d = new Date(a.getFullYear(), a.getMonth(), i);
          bars.push({ key: formatKey(d), label: i + "", date: d });
        }
        label = `${a.getFullYear()}年${a.getMonth() + 1}月`;
      } else if (period === "year") {
        start = new Date(a.getFullYear(), 0, 1, 0, 0, 0, 0);
        end = new Date(a.getFullYear(), 11, 31, 23, 59, 59, 999);
        const monthLabels = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
        for (let i = 0; i < 12; i++) {
          const d = new Date(a.getFullYear(), i, 1);
          bars.push({ key: "M" + (i + 1), label: monthLabels[i], date: d, month: i + 1 });
        }
        label = `${a.getFullYear()}年`;
      } else {
        /* total：按最近 12 个月聚合 */
        start = new Date(a.getFullYear(), a.getMonth() - 11, 1, 0, 0, 0, 0);
        end = new Date(a.getFullYear(), a.getMonth() + 1, 0, 23, 59, 59, 999);
        const monthLabels = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
        for (let i = 0; i < 12; i++) {
          const d = new Date(start.getFullYear(), start.getMonth() + i, 1);
          bars.push({
            key: "M" + (d.getMonth() + 1) + "_" + d.getFullYear(),
            label: monthLabels[d.getMonth()],
            date: d,
            month: d.getMonth() + 1,
            year: d.getFullYear(),
          });
        }
        label = `${start.getFullYear()}年${start.getMonth() + 1}月 ~ ${end.getFullYear()}年${end.getMonth() + 1}月`;
      }
      return { start, end, label, bars };
    }

    /* 根据日期范围过滤缓存中的记录 */
    _filterLifeLogDockByRange(records, start, end) {
      if (!records || !records.length) return [];
      const sMs = start.getTime();
      const eMs = end.getTime();
      return records.filter((r) => {
        if (!r.date) return false;
        const d = new Date(r.date + "T00:00:00");
        const t = d.getTime();
        return t >= sMs && t <= eMs;
      });
    }
    /* 渲染 Dock 统计视图。
       侧栏只有 260~300px 宽，常见统计面板那套「柱图 + 圆环 + 数字格」在这里
       既挤又读不出结论。这一页改成轻迹自己的读法 —— **按分组看时间**：
         1. 主卡：这周期一共记了多久（不是条数 —— 轻迹记的是时间）；
            下面挂记录天数 / 条数 / 日均 / 已记录比例；
          2. 「时间占比」：落到**具体类型**（睡觉 / 写代码 / 跑步…）——
             环形图按类型着色，下面是类型占比清单
             （色点 + 类型名 + 时长 + 百分比 + 进度条），
             "时间主要被哪几件事吃掉"一眼就看出来；
         3. 「时间去哪了」：**可折叠**的分组 → 类型明细树，展开才铺开，
            不展开时只占一行，不抢上面那两条主结论；
         4. 「这一年 · 近 53 周」热力图：整年有没有断档一眼可见。
       时长口径全部走 _statsTypeDurations —— 与时间轴 / 表格 / 工作台同一把尺，
       这里看到的分钟数与别处对得上，不会各算各的。 */
    _renderLifeLogDockStats(root) {
      const statsEl = root.querySelector("#north-lifelog-dock-stats");
      if (!statsEl) return;
      if (!this._lifelogDockStatsPeriod) this._lifelogDockStatsPeriod = "week";
      if (!this._lifelogDockStatsAnchor) this._lifelogDockStatsAnchor = new Date();
      const period = this._lifelogDockStatsPeriod;
      const anchor = this._lifelogDockStatsAnchor;
      const { start, end, label } = this._computeLifeLogDockPeriod(period, anchor);
      const records = this._filterLifeLogDockByRange(this._lifelogDockCache || [], start, end);

      const esc = (s) =>
        String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      const fmtKey = (d) =>
        d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      /* 时长文案：中文紧凑写法（8时20分 / 37时5分），横条后面挂得下。
         超过一天也**不进位成天** —— 「1天13时」没人这么读，
         累计成 37 时 13 分 才是时长统计该有的样子。 */
      const fmtDurCn = (min) => {
        const total = Math.max(0, Math.round(min || 0));
        if (total < 60) return `${total}分`;
        const h = Math.floor(total / 60);
        const m = total % 60;
        return m ? `${h}时${m}分` : `${h}时`;
      };
      /* 主数字拆成「数值 + 单位」两段 —— 「33」用大字、「时20分」用小字挂在旁边，
         比一整串同等字号读起来更像一个数，而不是一行字。 */
      const fmtDurSplit = (min) => {
        const total = Math.max(0, Math.round(min || 0));
        if (total < 60) return { num: `${total}`, unit: "分" };
        const h = Math.floor(total / 60);
        const m = total % 60;
        return { num: `${h}`, unit: m ? `时${m}分` : "时" };
      };

      /* —— 时长：与时间轴 / 表格 / 工作台同一把尺 —— */
      const dur = this._statsTypeDurations(records);
      const typeMin = dur.minutes;
      const typeCnt = dur.counts;
      let totalMin = 0;
      typeMin.forEach((m) => {
        totalMin += m;
      });

      /* —— 天数 / 条数 —— */
      const daySet = new Set();
      records.forEach((r) => {
        if (r && r.date) daySet.add(r.date);
      });
      const coveredDays = daySet.size;
      const totalCount = records.length;

      /* 覆盖率的分母：当前周期只算到今天（周一早上看本周，
         分母里塞着 6 个还没到的日子，比例永远上不去），历史周期算满。 */
      const todayKey = this._calKey(new Date());
      const startKey = this._calKey(start);
      const endKey = this._calKey(end);
      const denomDays =
        todayKey >= startKey && todayKey <= endKey
          ? Math.round(
              (new Date(todayKey + "T00:00:00").getTime() -
                new Date(startKey + "T00:00:00").getTime()) /
                86400000
            ) + 1
          : Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
      const coverPct = Math.min(
        100,
        Math.round((coveredDays / Math.max(1, denomDays)) * 100)
      );
      /* 日均摊到**已过的这些天**（含没记录的天）——
         「这段时间平均每天投入多少」才是日均该答的问题；
         只按有记录的天摊，读起来会像"每天都记满"。 */
      const avgMin = denomDays > 0 ? totalMin / denomDays : 0;

      /* —— 「只记录」口径的记录不计入时长，但记录本身还在 ——
         说清楚这条，数字才不至于看着像丢了什么。 —— */
      let offCount = 0;
      records.forEach((r) => {
        if (this._typeStatRole(r && r.type) === "off") offCount += 1;
      });

      /* —— 类型分组 → 类型：插件自己的层级（与「图谱」同一套） ——
         同名类型以先出现的分组为准（与 _calMapGroupOf 同口径），
         没归到任何分组的类型收进「未分组」。 —— */
      const groupOf = new Map();
      (this.data.typeGroups || []).forEach((g) => {
        const gname = String((g && g.name) || "").trim() || "未分组";
        (g.items || []).forEach((it) => {
          const tname = String((it && it.name) || "").trim();
          if (!tname || groupOf.has(tname)) return;
          groupOf.set(tname, gname);
        });
      });
      const groups = [];
      const groupIndex = new Map();
      (this.data.typeGroups || []).forEach((g) => {
        const gname = String((g && g.name) || "").trim() || "未分组";
        if (groupIndex.has(gname)) return;
        groupIndex.set(gname, groups.length);
        groups.push({ name: gname, color: (g && g.color) || "", types: [] });
      });
      let otherGroup = null;
      typeMin.forEach((m, tname) => {
        const cnt = typeCnt.get(tname) || 0;
        if (!cnt) return;
        const gname = groupOf.get(tname) || "";
        let g = null;
        if (gname) {
          const idx = groupIndex.get(gname);
          if (idx != null) g = groups[idx];
        }
        if (!g) {
          if (!otherGroup) {
            otherGroup = { name: "未分组", color: "", types: [] };
            groups.push(otherGroup);
          }
          g = otherGroup;
        }
        g.types.push({
          name: tname,
          min: m,
          cnt,
          color: this._dockTypeColor(tname) || "",
        });
      });

      /* —— 分组级汇总（环形图 + 占比清单的数据源） ——
         分组顺序 = 用户在设置里排的顺序（固定 → 成长 → 工作 → 荒废 → 其他），
         那套顺序本身就是用户对生活重要性的排序，不按数字重排；
         环形图与清单按**时长占比降序**，谁吃掉了大头谁排前面 —— 
         占比图讲的是「谁多谁少」，所以那张图里按数字排。 —— */
      const groupRows = groups
        .filter((g) => g.types.length > 0)
        .map((g) => ({
          name: g.name,
          color: this._dockGroupColor(g),
          min: g.types.reduce((s, t) => s + t.min, 0),
          cnt: g.types.reduce((s, t) => s + t.cnt, 0),
          types: g.types,
        }))
        .sort((a, b) => b.min - a.min || b.cnt - a.cnt);

      /* —— 类型级汇总：「时间占比」这一卡的数据源 ——
         这一层落到**具体类型**（睡觉 / 写代码 / 跑步…），不是上面那种大分组。
         原因很实在：「时间去哪了」回答的是"我这几个生活领域各占多少"，
         已经够了；而"到底哪件事吃掉了我的时间"这种问题，
         只有落到具体类型上才问得出口 —— 分组一平均，最耗时间的那件事就被埋掉了。
         顺序按时长降序：占比图讲的是"谁多谁少"，谁吃大头谁排前面。 */
      const typeRows = [];
      groups.forEach((g) => {
        g.types.forEach((t) => {
          typeRows.push({
            name: t.name,
            min: t.min,
            cnt: t.cnt,
            color: t.color || this._dockTypeColor(t.name) || "",
            group: g.name,
          });
        });
      });
      typeRows.sort((a, b) => b.min - a.min || b.cnt - a.cnt);

      /* 组内按时长降序；每组只铺 3 个类型，其余合成一行 ——
         窄栏里铺满十几行谁都读不下去，「时间花在哪」只需要看清大头。 */
      const maxTypeMin = Math.max(
        1,
        ...groupRows.map((g) => Math.max(0, ...g.types.map((t) => t.min)))
      );
      /* 整段没有可算时长的记录时，别铺一排空分组 —— 直接说没东西可看。 */
      const hasTree = groupRows.length > 0;
      const treeHtml = hasTree
        ? groupRows
            .map((g) => {
              const gMin = g.types.reduce((s, t) => s + t.min, 0);
              const sorted = g.types.slice().sort((a, b) => b.min - a.min);
              /* 前 3 个类型都留下（包括 0 时长的 —— 那通常是被设成
                 「只记录」的类型，它确实没有时长，但条数在那里，不能装作没有） */
              const shown = sorted.slice(0, 3);
              const rest = sorted.filter((t) => shown.indexOf(t) < 0);
              const restMin = rest.reduce((s, t) => s + t.min, 0);
              const rows = shown
                .map(
                  (t) => `<div class="north-dock-st-trow" data-tip="${esc(t.name)} · ${t.cnt} 条 · ${esc(
                    fmtDurCn(t.min)
                  )}">
                    <span class="north-dock-st-tname"><i class="north-dock-st-dot" style="background:${esc(
                      t.color
                    )}"></i>${esc(t.name)}</span>
                    <span class="north-dock-st-tval">${
                      t.min > 0 ? esc(fmtDurCn(t.min)) : "—"
                    }</span>
                    <span class="north-dock-st-ttrack"><i style="width:${Math.max(
                      2,
                      Math.round((t.min / maxTypeMin) * 100)
                    )}%;background:${esc(t.color)}"></i></span>
                  </div>`
                )
                .join("");
              const restRow = rest.length
                ? `<div class="north-dock-st-trow is-rest" data-tip="${rest
                    .map((t) => `${t.name} · ${t.cnt} 条`)
                    .join(" / ")}">
                    <span class="north-dock-st-tname">其他 ${rest.length} 项</span>
                    <span class="north-dock-st-tval">${
                      restMin > 0 ? esc(fmtDurCn(restMin)) : "—"
                    }</span>
                    <span class="north-dock-st-ttrack"><i style="width:${Math.max(
                      2,
                      Math.round((restMin / maxTypeMin) * 100)
                    )}%;background:var(--b3-theme-on-surface-light)"></i></span>
                  </div>`
                : "";
              /* 组头只在组里有多个类型时给合计 —— 只挂一个类型时，
                 那个数字与下面那行完全重复，白占一行。 */
              return `<div class="north-dock-st-grp">
                  <div class="north-dock-st-grphead">
                    <span class="north-dock-st-grpdot" style="background:${esc(g.color)}"></span>
                    <span class="north-dock-st-grpname">${esc(g.name)}</span>
                    ${
                      g.types.length > 1
                        ? `<span class="north-dock-st-grpval">${esc(fmtDurCn(gMin))}</span>`
                        : ""
                    }
                  </div>
                  ${rows}${restRow}
                </div>`;
            })
            .join("")
        : `<div class="north-dock-st-empty">这段时间还没有能算出时长的记录</div>`;

      /* —— 环形图：按**具体类型**着色，一类型一块 ——
         类型比分组多得多（十几二十种），全画出来环图就成了饼渣，
         谁占多少根本看不出来。所以环图只画占比最高的几种，
         剩下的合成一段灰的「其他 N 项」；
         下面的清单照样逐条列全 —— 环图负责一眼看个大概，清单才是明细。 */
      const DONUT_MAX = 8;
      const donutTypes = typeRows.filter((t) => t.min > 0);
      const donutTop = donutTypes.slice(0, DONUT_MAX);
      const donutRest = donutTypes.slice(DONUT_MAX);
      const donutRows = donutTop.slice();
      if (donutRest.length) {
        donutRows.push({
          name: `其他 ${donutRest.length} 项`,
          min: donutRest.reduce((s, t) => s + t.min, 0),
          /* 合成段压暗一档：浅灰系的类型（比如「睡眠」这种中性色）
             跟它挨在一起时，"其他"那一段会跟真类型混成一片 */
          color: "color-mix(in srgb, var(--b3-theme-on-surface-light) 45%, transparent)",
        });
      }
      const DONUT_S = 120;
      const DONUT_C = DONUT_S / 2;
      const DONUT_R = 44;
      const DONUT_CIRC = 2 * Math.PI * DONUT_R;
      const DONUT_GAP = donutRows.length > 1 ? 2 : 0;
      let donutAcc = 0;
      const donutSegs = donutRows
        .map((g) => {
          const frac = totalMin > 0 ? g.min / totalMin : 0;
          const len = Math.max(0, frac * DONUT_CIRC - DONUT_GAP);
          const seg = `<circle cx="${DONUT_C}" cy="${DONUT_C}" r="${DONUT_R}" fill="none" stroke-width="15" style="stroke:${g.color}" stroke-dasharray="${len.toFixed(2)} ${(
            DONUT_CIRC - len
          ).toFixed(2)}" stroke-dashoffset="${(-donutAcc).toFixed(2)}" class="north-dock-st-donut-seg" data-tip="${esc(
            `${g.name} · ${fmtDurCn(g.min)} · ${(frac * 100).toFixed(1)}%`
          )}"></circle>`;
          donutAcc += frac * DONUT_CIRC;
          return seg;
        })
        .join("");
      const donutHtml = donutRows.length
        ? `<div class="north-dock-st-donut">
              <svg viewBox="0 0 ${DONUT_S} ${DONUT_S}" role="img" aria-label="类型时长占比环形图">
                <g transform="rotate(-90 ${DONUT_C} ${DONUT_C})">${donutSegs}</g>
              </svg>
              <div class="north-dock-st-donut-center">
                <b>${esc(fmtDurCn(totalMin))}</b>
                <span>${donutTypes.length} 种类型</span>
              </div>
            </div>`
        : "";

      /* —— 类型占比清单：色点 + 类型名 + 时长 + 百分比 + 进度条 ——
         每行都带一个进度条，条长 = 这个类型占总时长的比例，
         十几行铺下来，"时间主要被哪几件事吃掉"一眼就出来了。 */
      /* 类型特别多时（自己加了几十个类型）清单会长到把整页撑爆，
         尾部那批全是 1%、2% 的零头，合成一行反而更好读。 */
      const LEGEND_MAX = 20;
      const legendRows = typeRows.slice(0, LEGEND_MAX);
      const legendRest = typeRows.slice(LEGEND_MAX);
      const legendHtml = typeRows.length
        ? legendRows
            .map((t) => {
              const frac = totalMin > 0 ? (t.min / totalMin) * 100 : 0;
              return `<div class="north-dock-st-lg" data-tip="${esc(
                `${t.group} · ${t.name} · ${t.cnt} 条 · ${fmtDurCn(t.min)}`
              )}">
                <i class="north-dock-st-lg-dot" style="background:${esc(t.color)}"></i>
                <span class="north-dock-st-lg-name">${esc(t.name)}</span>
                <span class="north-dock-st-lg-val">${
                  t.min > 0 ? esc(fmtDurCn(t.min)) : "—"
                }</span>
                <span class="north-dock-st-lg-pct">${frac.toFixed(1)}%</span>
                <span class="north-dock-st-lg-track"><i style="width:${Math.max(
                  2,
                  Math.round(frac)
                )}%;background:${esc(t.color)}"></i></span>
              </div>`;
            })
            .join("") +
          (legendRest.length
            ? (() => {
                const restMin = legendRest.reduce((s, t) => s + t.min, 0);
                const frac = totalMin > 0 ? (restMin / totalMin) * 100 : 0;
                return `<div class="north-dock-st-lg is-rest" data-tip="${esc(
                  legendRest
                    .map((t) => `${t.group} · ${t.name} · ${t.cnt} 条`)
                    .join(" / ")
                )}">
                  <i class="north-dock-st-lg-dot" style="background:color-mix(in srgb, var(--b3-theme-on-surface-light) 45%, transparent)"></i>
                  <span class="north-dock-st-lg-name">其他 ${legendRest.length} 项</span>
                  <span class="north-dock-st-lg-val">${
                    restMin > 0 ? esc(fmtDurCn(restMin)) : "—"
                  }</span>
                  <span class="north-dock-st-lg-pct">${frac.toFixed(1)}%</span>
                  <span class="north-dock-st-lg-track"><i style="width:${Math.max(
                    2,
                    Math.round(frac)
                  )}%;background:color-mix(in srgb, var(--b3-theme-on-surface-light) 45%, transparent)"></i></span>
                </div>`;
              })()
            : "")
        : "";

      /* 折叠状态下，标题行右侧仍报一句「谁占了大头」——
         收起来不等于把信息藏没了，点开之前先给个结论。 */
      const treeHint = groupRows.length
        ? groupRows
            .slice(0, 3)
            .map((g) => {
              const frac = totalMin > 0 ? ((g.min / totalMin) * 100).toFixed(0) : 0;
              return `${g.name} ${frac}%`;
            })
            .join(" · ")
        : "";

      /* 「时间占比」折叠时的提示：类型级的结论 —— 哪几件事吃掉了大头。 */
      const shareHint = typeRows.length
        ? typeRows
            .slice(0, 3)
            .map((t) => {
              const frac = totalMin > 0 ? ((t.min / totalMin) * 100).toFixed(0) : 0;
              return `${t.name} ${frac}%`;
            })
            .join(" · ")
        : "";

      const heatHtml = this._renderLifeLogDockHeatmap(anchor);

      statsEl.innerHTML = `
            <div class="north-dock-st-top">
                <div class="north-dock-st-seg">
                    <button class="north-dock-st-seg-btn ${
                      period === "week" ? "is-active" : ""
                    }" data-period="week" type="button">周</button>
                    <button class="north-dock-st-seg-btn ${
                      period === "month" ? "is-active" : ""
                    }" data-period="month" type="button">月</button>
                    <button class="north-dock-st-seg-btn ${
                      period === "year" ? "is-active" : ""
                    }" data-period="year" type="button">年</button>
                </div>
            </div>
            <div class="north-dock-st-nav">
                <button class="north-dock-st-nav-btn" id="lifelog-dock-stat-prev" type="button" aria-label="上一个周期">
                    <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#iconLeft"></use></svg>
                </button>
                <span class="north-dock-st-nav-label">${esc(label)}</span>
                <button class="north-dock-st-nav-btn" id="lifelog-dock-stat-next" type="button" aria-label="下一个周期">
                    <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use xlink:href="#iconRight"></use></svg>
                </button>
            </div>

            <div class="north-dock-st-hero">
                <div class="north-dock-st-hero-top">
                    <span class="north-dock-st-hero-dates">这段时间记了</span>
                    <span class="north-dock-st-hero-badge"><b>${coveredDays}</b> / ${denomDays} 天</span>
                </div>
                <div class="north-dock-st-hero-main">
                    <span class="north-dock-st-hero-lead">
                        ${
                          totalCount > 0
                            ? (() => {
                                const d = fmtDurSplit(totalMin);
                                return `<span class="north-dock-st-hero-num">${esc(
                                  d.num
                                )}</span><span class="north-dock-st-hero-unit">${esc(
                                  d.unit
                                )}</span>`;
                              })()
                            : `<span class="north-dock-st-hero-num">0</span><span class="north-dock-st-hero-unit">分</span>`
                        }
                    </span>
                    <span class="north-dock-st-hero-kpis">
                        ${
                          totalCount > 0
                            ? `<span class="north-dock-st-kpi"><i>日均</i><b>${esc(
                                fmtDurCn(avgMin)
                              )}</b></span>`
                            : ""
                        }
                        <span class="north-dock-st-kpi"><i>条数</i><b>${totalCount}</b></span>
                    </span>
                </div>
                <div class="north-dock-st-covrow">
                    <div class="north-dock-st-cov">
                        <i style="width:${coverPct}%"></i>
                    </div>
                    <span class="north-dock-st-covpct">${coverPct}%</span>
                </div>
                ${
                  offCount
                    ? `<div class="north-dock-st-hero-note is-off"><b>${offCount}</b> 条按「只记录」口径，不计入时长</div>`
                    : ""
                }
                ${
                  totalCount === 0
                    ? `<div class="north-dock-st-hero-note is-off">这段时间还没有记录</div>`
                    : ""
                }
            </div>

            <div class="north-dock-st-card north-dock-st-fold ${
              this.data.lifelogStatsShareOpen === true ? "" : "is-folded"
            }">
                <div class="north-dock-st-cardhead is-toggle" data-dock-stat-fold="share">
                    <span class="north-dock-st-cardtitle">时间占比</span>
                    <span class="north-dock-st-cardsub">${
                      this.data.lifelogStatsShareOpen === true
                        ? "按具体类型"
                        : esc(shareHint)
                    }</span>
                    <svg class="north-dock-st-chev" viewBox="0 0 24 24" width="13" height="13"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </div>
                <div class="north-dock-st-foldbody">
                    ${donutHtml}
                    <div class="north-dock-st-legend">${legendHtml}</div>
                    ${
                      legendHtml
                        ? ""
                        : `<div class="north-dock-st-empty">这段时间还没有能算出时长的记录</div>`
                    }
                </div>
            </div>

            <div class="north-dock-st-card north-dock-st-fold ${
              this.data.lifelogStatsTreeOpen === true ? "" : "is-folded"
            }">
                <div class="north-dock-st-cardhead is-toggle" data-dock-stat-fold="tree">
                    <span class="north-dock-st-cardtitle">时间去哪了</span>
                    <span class="north-dock-st-cardsub">${
                      this.data.lifelogStatsTreeOpen === true ? "按分组看明细" : esc(treeHint)
                    }</span>
                    <svg class="north-dock-st-chev" viewBox="0 0 24 24" width="13" height="13"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </div>
                <div class="north-dock-st-foldbody">
                    <div class="north-dock-st-tree">${treeHtml}</div>
                </div>
            </div>

            <div class="north-dock-st-card north-dock-st-heat">
                <div class="north-dock-st-cardhead">
                    <span class="north-dock-st-cardtitle">这一年</span>
                    <span class="north-dock-st-cardsub">近 53 周</span>
                </div>
                ${heatHtml}
            </div>
        `;
      statsEl.querySelectorAll(".north-dock-st-seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          this._lifelogDockStatsPeriod = btn.dataset.period;
          this._lifelogDockStatsAnchor = new Date();
          this._renderLifeLogDockStats(root);
        });
      });
      const prevBtn = statsEl.querySelector("#lifelog-dock-stat-prev");
      const nextBtn = statsEl.querySelector("#lifelog-dock-stat-next");
      if (prevBtn && period !== "total") {
        prevBtn.addEventListener("click", () => this._navLifeLogDockStats(-1));
      } else if (prevBtn) {
        prevBtn.disabled = true;
      }
      if (nextBtn && period !== "total") {
        nextBtn.addEventListener("click", () => this._navLifeLogDockStats(1));
      } else if (nextBtn) {
        nextBtn.disabled = true;
      }
      /* 两张可折叠卡的折叠 / 展开：只切 class，不整页重画 —— */
      statsEl.querySelectorAll("[data-dock-stat-fold]").forEach((foldBtn) => {
        foldBtn.addEventListener("click", () => {
          const card = foldBtn.closest(".north-dock-st-fold");
          if (!card) return;
          const folded = card.classList.toggle("is-folded");
          const isShare = foldBtn.dataset.dockStatFold === "share";
          if (isShare) this.data.lifelogStatsShareOpen = !folded;
          else this.data.lifelogStatsTreeOpen = !folded;
          /* 标题行右侧那句话跟着换：展开时说明里面是什么，
             收起时直接给结论（谁占了大头）。 */
          const sub = foldBtn.querySelector(".north-dock-st-cardsub");
          if (sub) {
            sub.textContent = isShare
              ? folded
                ? shareHint
                : "按具体类型"
              : folded
                ? treeHint
                : "按分组看明细";
          }
          this._persist("保存统计折叠状态");
        });
      });
    }


    /* 统计 anchor 周期加减 */
    _navLifeLogDockStats(delta) {
      const period = this._lifelogDockStatsPeriod || "week";
      const anchor = new Date(this._lifelogDockStatsAnchor || new Date());
      if (period === "week") anchor.setDate(anchor.getDate() + 7 * delta);
      else if (period === "month") anchor.setMonth(anchor.getMonth() + delta);
      else if (period === "year") anchor.setFullYear(anchor.getFullYear() + delta);
      this._lifelogDockStatsAnchor = anchor;
      const root = this._lifeLogDockEl;
      if (root) this._renderLifeLogDockStats(root);
    }

    /* 渲染底部热力图（近 12 个月） */
    _renderLifeLogDockHeatmap(anchor) {
      /* 「近 53 周」网格（GitHub 贡献图那种）：列 = 周、行 = 星期。
         侧栏只有 260~300px，53 列挤成一行时每格不到 4px，只能看出"有 / 没有"；
         所以拆成上下两段（27 + 26 周），每格约 6~7px，月份标记跟着各自那段走，
         连续的空白期 / 连记几天依然一眼能看出来。
         从 anchor 往前推满 53 周，最后一段的最后一列是本周，右侧不留半截。 */
      const a = anchor || new Date();
      const dayCount = new Map();
      (this._lifelogDockCache || []).forEach((r) => {
        if (!r || !r.date) return;
        dayCount.set(r.date, (dayCount.get(r.date) || 0) + 1);
      });
      const counts = Array.from(dayCount.values());
      const maxDay = Math.max(1, ...counts);
      const keyOf = (d) =>
        d.getFullYear() +
        "-" +
        String(d.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(d.getDate()).padStart(2, "0");
      /* 把本周日当成最后一列的最后一行，往前数 52 周 */
      const endDay = new Date(a.getFullYear(), a.getMonth(), a.getDate());
      const endDow = endDay.getDay();
      endDay.setDate(endDay.getDate() + (6 - endDow));
      const startDay = new Date(endDay);
      startDay.setDate(startDay.getDate() - 7 * 52 - 6);
      const weeks = [];
      let activeDays = 0;
      const cursor = new Date(startDay);
      for (let w = 0; w < 53; w++) {
        const cells = [];
        for (let d = 0; d < 7; d++) {
          const key = keyOf(cursor);
          const future = cursor.getTime() > new Date().getTime();
          const n = future ? 0 : dayCount.get(key) || 0;
          if (n > 0) activeDays += 1;
          let level = 0;
          if (n > 0) level = Math.min(4, Math.ceil((n / maxDay) * 4));
          cells.push(
            `<span class="north-dock-st-heat-cell${
              future ? " is-future" : ""
            }${level ? " lv-" + level : ""}" data-tip="${key} · ${
              n ? n + " 条" : "没有记录"
            }"></span>`
          );
          cursor.setDate(cursor.getDate() + 1);
        }
        const colStart = new Date(cursor);
        colStart.setDate(colStart.getDate() - 7);
        weeks.push({ cells, month: colStart.getMonth() });
      }
      const blocks = [];
      const chunkSize = 27;
      for (let i = 0; i < weeks.length; i += chunkSize) {
        const chunk = weeks.slice(i, i + chunkSize);
        const markItems = [];
        let lastMonth = -1;
        chunk.forEach((wk, idx) => {
          if (wk.month === lastMonth) return;
          lastMonth = wk.month;
          /* 段首那个月往往只剩一两周，紧跟着就是下个月：
             两个标签会叠在一起。间距不足 3 列时用后一个顶掉前一个，
             留下真正占满这一段的新月份。 */
          const prev = markItems[markItems.length - 1];
          const item = { idx, month: lastMonth };
          if (prev && idx - prev.idx < 3) markItems[markItems.length - 1] = item;
          else markItems.push(item);
        });
        const marks = markItems.map((m) => {
          const pct = (m.idx / chunk.length) * 100;
          /* 靠近右端的月份标签改成右对齐，避免最后一个月被卡片裁掉 */
          return `<span class="north-dock-st-heat-mark" style="left:${pct}%;${
            pct > 82 ? "transform:translateX(-100%)" : ""
          }">${m.month + 1}月</span>`;
        });
        blocks.push(`<div class="north-dock-st-heat-block">
            <div class="north-dock-st-heat-marks">${marks.join("")}</div>
            <div class="north-dock-st-heat-grid" style="grid-template-columns:repeat(${chunk.length},minmax(0,1fr))">${chunk
              .map((wk) => `<div class="north-dock-st-heat-col">${wk.cells.join("")}</div>`)
              .join("")}</div>
          </div>`);
      }
      return `<div class="north-dock-st-heat">
            ${blocks.join("")}
            <div class="north-dock-st-heat-foot">
                <span>近一年记了 ${activeDays} 天</span>
                <span class="north-dock-st-heat-legend">少<i class="lv-0"></i><i class="lv-1"></i><i class="lv-2"></i><i class="lv-3"></i><i class="lv-4"></i>多</span>
            </div>
        </div>`;
    }

    /* ===================== 日记文档 ===================== */

    _validId(id) {
      return ID_RE.test(id || "");
    }

    _getNotebook() {
      const id = (this.data.notebook || "").trim();
      return this._validId(id) ? id : "";
    }

    /* 读取文档元信息（带缓存）：
       { date, daily, box, title, conflict }
       daily    —— 是否为每日笔记（带 custom-dailynote-YYYYMMDD 属性）
       conflict —— 是否为同步冲突副本（(Conflicted ...)），只读不写 */
    async _docMetaOf(docId) {
      if (!this._validId(docId)) {
        return { date: "", daily: false, box: "", title: "", conflict: false };
      }
      if (this._docMeta.has(docId)) return this._docMeta.get(docId);
      /* 请求期间先占位一个 Promise；resolve 后把缓存替换成「已解析对象」，
         这样 _inScopeCached() 这类不需要 await 的同步路径才能读到结果。 */
      const pending = this._fetchDocMeta(docId)
        .then((meta) => {
          this._docMeta.set(docId, meta);
          return meta;
        })
        .catch((e) => {
          this._docMeta.delete(docId); /* 失败不缓存，允许下次重试 */
          console.warn(`${NAME}：读取文档属性失败`, e);
          /* 失败兜底也用「文档创建日」而不是「今天」：
             「今天」是本机时钟，一台设备读失败、另一台读成功时，
             两边算出的 date 不一样，同一块记录就因为这个键打起来。 */
          return {
            date: compactDate(String(docId).slice(0, 8)),
            daily: false,
            box: "",
            title: "",
            conflict: false,
          };
        });
      this._docMeta.set(docId, pending);
      return pending;
    }

    async _fetchDocMeta(docId) {
      const created = compactDate(String(docId).slice(0, 8));
      if (!this._validId(docId)) {
        return { date: created, daily: false, box: "", title: "", conflict: false };
      }
      /* 1. 文档属性：找 custom-dailynote-YYYYMMDD（键名或取值命中都算日记） */
      let dailyDate = "";
      try {
        const resp = await this._request("/api/attr/getBlockAttrs", { id: docId });
        const attrs = resp.data && typeof resp.data === "object" ? resp.data : {};
        for (const key of Object.keys(attrs)) {
          if (key.indexOf("custom-dailynote-") !== 0) continue;
          dailyDate =
            compactDate(key.slice("custom-dailynote-".length)) ||
            compactDate(attrs[key]);
          if (dailyDate) break;
        }
      } catch (e) {
        console.warn(`${NAME}：读取文档属性失败`, e);
      }
      /* 2. 所属笔记本与标题：前者供「指定笔记本」范围用，后者供日期推断用 */
      let box = "";
      let title = "";
      try {
        const resp = await this._request("/api/query/sql", {
          stmt: `SELECT box, content FROM blocks WHERE id = '${docId}'`,
        });
        const rows = resp.code === 0 && Array.isArray(resp.data) ? resp.data : [];
        if (rows[0]) {
          box = rows[0].box || "";
          title = rows[0].content || "";
        }
      } catch (e) {
        console.warn(`${NAME}：读取文档位置失败`, e);
      }
      /* 3. 日期优先级：日记属性 > 标题里的日期 > 文档创建日
         不用「今天」兜底 —— 那是本机时钟：跨零点或两台设备时区不同的时候，
         两边会算出不同日期，写进块属性就成了一次「两端改成不同值」的冲突。
         实在判不出来就让 date 为空，_tagAttrs 会跳过这个键 —— 不写就没有分歧。 */
      const date = dailyDate || dateFromText(title) || created;
      /* 同步冲突副本（(Conflicted ...)）只读：
         它们是思源合并失败时留下的临时文档，里面的块 ID 与正文可能和原文
         各成一套。往副本里写属性 / 追加记录，只会在下一次同步时继续制造分歧。
         这里把判定结果放进 meta，所有写入路径统一看这一个标记。 */
      const conflict = isConflictTitle(title);
      return { date, daily: !!dailyDate, box, title, conflict };
    }

    /* 当前记录范围：daily（仅日记）/ notebook（指定笔记本）/ all（全部文档） */
    _recordScope() {
      return normRecordScope(this.data && this.data.recordScope);
    }

    /* 文档是否落在记录范围内。
       notebook 档若没选笔记本，退回「仅日记」判定，避免整档失效。 */
    _inScope(meta) {
      if (!meta) return false;
      /* 冲突副本一律不进入写入路径：可以显示（只读），但不再打标 / 补写属性。
         「只读」而不是「完全忽略」—— 副本里往往有比原文更全的记录，
         用户在合并前仍然需要看到它们。 */
      if (meta.conflict) return false;
      const scope = this._recordScope();
      if (scope === "all") return true;
      if (scope === "notebook") {
        const notebook = this._getNotebook();
        if (!notebook) return !!meta.daily;
        return !!meta.box && meta.box === notebook;
      }
      return !!meta.daily;
    }

    /* 同步版的「该文档是否在记录范围内」：只读已就绪的缓存，不发请求。
       返回 true / false；缓存还是 Promise（请求进行中）时返回 null 表示未知。 */
    _inScopeCached(docId) {
      if (!this._validId(docId)) return null;
      const cached = this._docMeta.get(docId);
      if (!cached || typeof cached.then === "function") return null;
      return this._inScope(cached);
    }

    /* 当前范围下一篇都没命中时的提示语，按范围给出可操作的下一步 */
    _scopeMissHint() {
      const scope = this._recordScope();
      if (scope === "notebook" && !this._getNotebook()) {
        return "请先在设置中选择笔记本，或把「记录范围」改成「全部文档」";
      }
      if (scope === "notebook") {
        return "当前打开的文档不在所选笔记本内，请检查「记录范围」与笔记本设置";
      }
      if (scope === "all") {
        return "当前打开的文档里没有可处理的段落";
      }
      return "当前打开的文档不是每日笔记；想在别的文档里也能记录，请把设置中的「记录范围」改为「指定笔记本」或「全部文档」";
    }

    /* 当前正在编辑的文档 ID。多标签并存时，隐藏的编辑器 offsetParent 为 null，
       会被排除，因此优先取可见的那个。 */
    _activeDocId() {
      const editors = Array.from(document.querySelectorAll(".protyle-wysiwyg"));
      for (const el of editors) {
        if (el.offsetParent === null) continue;
        const id = this._docIdOf(el);
        if (this._validId(id)) return id;
      }
      /* 兜底：都判不出可见性时，取第一个能解析出 ID 的编辑器 */
      for (const el of editors) {
        const id = this._docIdOf(el);
        if (this._validId(id)) return id;
      }
      return "";
    }

    /* Dock「＋添加记录」的写入目标。
       记录范围放开后优先写「当前打开的文档」——所见即所记；
       当前文档不在范围内、或没打开文档时，回落到目标日期的日记。
       当前打开的是冲突副本时，回到同一天的正常日记，绝不写入副本。
       返回 { docId, date }，失败时返回 null（提示已在内部发出）。 */
    async _pickRecordTarget() {
      /* 冲突副本只读：当前打开的如果是 (Conflicted ...)，不要再往里追加，
         而是回到同一天的正常日记 —— 副本是待合并的临时文件，往里写只会扩大分歧。
         注意不能一律回到「今天」：用户可能正在看旧日期的冲突副本，
         记录必须写回那一天，否则会串到今天的日记里。 */
      const currentId = this._activeDocId();
      let conflictDay = "";
      if (currentId) {
        const currentMeta = await this._docMetaOf(currentId);
        if (currentMeta && currentMeta.conflict) {
          conflictDay = String(currentMeta.date || "").replace(/-/g, "");
          showMessage(
            `${NAME}：当前是同步冲突副本（只读），已改为写入${
              currentMeta.date ? ` ${currentMeta.date} ` : "同一天"
            }的正常日记`
          );
        } else if (this._recordScope() !== "daily" && this._inScope(currentMeta)) {
          return { docId: currentId, date: currentMeta.date };
        }
      }
      const docId = await this._ensureDailyNote(conflictDay || undefined);
      if (!docId) return null;
      const meta = await this._docMetaOf(docId);
      /* 兜底用日记文档自己的创建日，不用「今天」：
         本机时钟在两台设备上可能不同，写进块属性就成了一次冲突源。 */
      return {
        docId,
        date: meta.date || compactDate(String(docId).slice(0, 8)),
      };
    }

    /* 创建或打开指定日期的日记并补记 custom-dailynote 属性；失败返回空串。
       day 为 YYYYMMDD；不传时按本机今天。传旧日期时只复用已有日记，
       找不到就返回空串 —— createDailyNote 只能创建今天的文档，
       不能拿它去补一个旧日期，否则会把记录错误地写进今天。

       为什么要先查一遍再 createDailyNote：
         思源的 createDailyNote 只会按「笔记本 + 当天路径」找文档；
         两台设备的日记保存路径 / 模板稍有差异时，它会在各自那边各建一份
         同名文档，同步后就被重命名为 (Conflicted ...)，而且两边的
         custom-lifelog-* 属性会各写一套。
         这里先按「目标日期的 custom-dailynote 属性」查现有文档：
           · 查到多份 → 取最早创建的那份（ID 前缀即创建时刻，确定性），
             并提示用户还有副本，建议合并；
           · 查到一份 → 直接用它，不再让内核重复创建；
           · 查不到 → 才交给 createDailyNote。
         这样即使两端路径设置不同，只要日记属性已经同步过来，就不会再建第二份。 */
    async _ensureDailyNote(dayArg) {
      const notebook = this._getNotebook();
      if (!notebook) {
        showMessage(`${NAME}：请先在插件设置中选择日记笔记本`);
        this._openSettings();
        return "";
      }
      const day = /^\d{8}$/.test(String(dayArg || "")) ? String(dayArg) : today();
      try {
        await this._request("/api/notebook/openNotebook", { notebook });
      } catch (e) {
        /* 已打开的笔记本会报错，这里忽略；其它错误留给下一步暴露 */
      }
      /* 1. 先查目标日期已有的日记（按属性，不依赖路径 / 标题） */
      const existing = await this._findDailyNotes(notebook, day);
      if (existing.length > 0) {
        const docId = existing[0];
        if (existing.length > 1) {
          showMessage(
            `${NAME}：${compactDate(day) || "该日期"}有 ${
              existing.length
            } 篇日记，已使用最早创建的那篇；请到文档树核对其余副本`
          );
        }
        await this._markDaily(docId);
        return docId;
      }
      /* 旧日期没有正常日记：不要调用 createDailyNote（它只会建今天），
         否则记录会串到今天的日记里。交给用户先处理冲突副本。 */
      if (day !== today()) {
        showMessage(
          `${NAME}：没有找到 ${compactDate(day)} 的正常日记，请先合并冲突副本后再记录`
        );
        return "";
      }
      let docId = "";
      try {
        const resp = await this._request("/api/filetree/createDailyNote", {
          notebook,
        });
        docId = resp.data && resp.data.id ? resp.data.id : "";
      } catch (e) {
        showMessage(
          `${NAME}：创建今日日记失败：${this._dailyNoteErrorHint(e.message)}`
        );
        return "";
      }
      if (!this._validId(docId)) {
        showMessage(`${NAME}：创建今日日记失败：返回数据异常`);
        return "";
      }
      await this._markDaily(docId);
      return docId;
    }

    /* 查某个笔记本里「某一天」的日记文档 ID 列表（按创建时间升序）。
       判定口径与 _fetchDocMeta 一致：属性键或取值命中 custom-dailynote-YYYYMMDD。
       用 SQL 直接查属性，避免把整个笔记本的文档都拉下来。
       返回的 ID 用块 ID 前缀（创建时刻）排序 —— 两端算出来顺序一样。 */
    async _findDailyNotes(notebook, day) {
      if (!this._validId(notebook) || !/^\d{8}$/.test(day)) return [];
      try {
        /* 必须走 _sqlAll 分页：无 LIMIT 的查询会被内核按「搜索结果显示数」
           截到前 64 行。日记属性一多，目标那天就可能落在截断之外 ——
           于是明明已有日记，插件却以为没有，又让 createDailyNote 建一份，
           正是「同名日记副本」的来源之一。 */
        /* 先精确查这一天的属性键（属性键 = custom-dailynote-YYYYMMDD），
           再补一次「取值命中」的宽松查询。前者通常只有一篇，分页开销很小；
           后者兜住手工把日期写进 value 的情况。 */
        const rows = await this._sqlAll(
          `SELECT b.id AS id, b.content AS title, a.name AS name, a.value AS value ` +
            `FROM attributes a INNER JOIN blocks b ON b.id = a.block_id ` +
            `WHERE b.box = '${notebook}' AND b.type = 'd' ` +
            `AND a.name = 'custom-dailynote-${day}' ` +
            `ORDER BY b.id`
        );
        try {
          const loose = await this._sqlAll(
            `SELECT b.id AS id, b.content AS title, a.name AS name, a.value AS value ` +
              `FROM attributes a INNER JOIN blocks b ON b.id = a.block_id ` +
              `WHERE b.box = '${notebook}' AND b.type = 'd' ` +
              `AND a.name LIKE 'custom-dailynote-%' AND a.value = '${day}' ` +
              `ORDER BY b.id`
          );
          rows.push(...loose);
        } catch (e) {
          /* 宽松查询失败不影响精确命中 */
        }
        const ids = new Set();
        for (const row of rows) {
          /* 冲突副本即便带着日记属性也不算「目标日期的日记」：
             它是待合并的临时文件，不能作为写入目标。 */
          if (isConflictTitle(row.title)) continue;
          const keyDay = compactDate(
            String(row.name || "").slice("custom-dailynote-".length)
          );
          const valDay = compactDate(row.value);
          if (keyDay === compactDate(day) || valDay === compactDate(day)) {
            if (this._validId(row.id)) ids.add(row.id);
          }
        }
        return Array.from(ids).sort();
      } catch (e) {
        console.warn(`${NAME}：查询已有日记失败`, e);
        return [];
      }
    }

    /* 内核报错翻译：createDailyNote 的失败原因偏隐晦，这里补上可照做的下一步。
       两种常见情况：笔记本未设置每日笔记保存路径、笔记本不存在。 */
    _dailyNoteErrorHint(msg) {
      const m = String(msg || "").trim();
      if (/路径/.test(m)) {
        return `${m}（可在「文档树」右键该笔记本 → 设置里填写每日笔记保存路径；或把插件设置里的「记录范围」改为「全部文档」，记录就不再依赖日记）`;
      }
      if (/notebook not found|笔记本不存在/i.test(m)) {
        return "所选日记笔记本不存在或已被删除，请在插件设置中重新选择";
      }
      return m || "未知错误";
    }

    /* 若文档尚未带 custom-dailynote-YYYYMMDD 属性，则补上日期标记；
       日期取文档 ID 的创建日，不用本机今天（旧日期补记不能标成今天）。 */
    async _markDaily(docId) {
      try {
        const meta = await this._docMetaOf(docId);
        if (meta.daily) return;
        /* 冲突副本只读：不补日记属性 —— 补上去等于把副本「转正」，
           下次同步它就会被当成另一篇正式日记，继续和原文抢位置。 */
        if (meta.conflict) return;
        /* 日记日期取文档自己的创建日期（思源日记也是这个口径），
           不用 today()：跨零点、或者两台设备时区不同的时候，
           today() 在两端会算出不同日期，同一个文档上就会多出一枚日记属性
           —— 属性是跟着文档同步的，这又是一次「两端改成不同值」的冲突源。
           文档 ID 前缀是创建时刻，随文档一起同步，两端算出来一样。 */
        const compact = compactDate(String(docId).slice(0, 8)) || today();
        await this._request("/api/attr/setBlockAttrs", {
          id: docId,
          attrs: { [`custom-dailynote-${compact}`]: compact },
        });
        /* 属性已变，缓存整体作废后重拉 —— 只改 date 会把 box / 标题丢掉，
           那样「指定笔记本」范围会判定失效。 */
        this._docMeta.delete(docId);
      } catch (e) {
        console.warn(`${NAME}：写入日记日期属性失败`, e);
      }
    }

    async _openDailyNote() {
      const docId = await this._ensureDailyNote();
      if (!docId) return;
      if (typeof openTab === "function") {
        openTab({ app: this.app, doc: { id: docId, action: ["cb-get-hl"] } });
      }
    }

    /* ===================== 打标核心 ===================== */

    /* 当前生效的属性名前缀（兜底默认 lifelog） */
    _attrPfx() {
      return normAttrPrefix(this.data && this.data.attrPrefix);
    }

    /* 按 key 生成块属性名：custom-<前缀>-<key> */
    _attr(key) {
      return `custom-${this._attrPfx()}-${key}`;
    }

    /* 这条记录应当拥有的全套块属性。
       每一个值都必须是「同一个块 + 同一份内容，在任何设备上都算得一样」的确定性值：
         content / type / time  来自正文，两端解析结果一致
         date                    来自文档属性（随文档一起同步，两端一致）
         created                 首次写入时用「块 ID 派生的创建时刻」兜底
         updated                 记录自身的发生时刻（文档日期 + 记录时间）
       这里任何一处改用「本机当前时间」，两台设备就会为同一块算出不同值，
       思源做块级三方合并时判成「同一块被改成不同值」→ 整篇生成 Conflicted 文档。
       （真实现场：手机端写 12:42:49，Windows 端写 12:56:17，同一批块全部对不上。） */
    _tagAttrs(blockId, info, date, existing) {
      const doneKey = this._attr(TASK_DONE_KEY);
      const doneVal = String(existing[doneKey] == null ? "" : existing[doneKey]);
      const createdKey = this._attr("created");
      const stamp = recordStamp(date, info.time);
      const attrs = {
        [this._attr("content")]: info.content,
        [this._attr("type")]: info.type,
        [this._attr("time")]: info.time,
        [this._attr("date")]: date,
        /* created 已经有了就原样保留（那是历史事实，别覆盖）；
           没有才用块 ID 派生的创建时刻补上 —— 不用本机时钟。
           （老版本留下的墙上时钟值由 _normalizeStampAttrs 统一洗成块创建时刻，
             这里保留的是已经洗过的干净值。） */
        [createdKey]:
          String(existing[createdKey] || "") ||
          idPrefixDateTime(blockId) ||
          stamp,
        [this._attr("updated")]: stamp,
        /* 完成状态是「用户点出来的」，不属于「从正文推导出来的」信息，
           所以这里必须原样带上 —— 少写这一个键就等于每次重新打标
           都把任务打回未完成。 */
        [doneKey]: doneVal,
      };
      /* 算不出确定性值的键干脆不写：空串在内核那里等于「删属性」，
         与其删掉一个好端端的属性，不如这一轮先不动它。 */
      if (!attrs[createdKey]) delete attrs[createdKey];
      if (!attrs[this._attr("updated")]) delete attrs[this._attr("updated")];
      if (!attrs[this._attr("date")]) delete attrs[this._attr("date")];
      return attrs;
    }

    /* 目标属性与现有属性是否完全一致。
       「完全一致」= 目标里有的键，现值都逐字相同；目标里没有的键（算不出来的）
       不参与比较（那些键这一轮不打算动）。
       只有真的不一致才写 —— 稳定状态下打开一次文档是**零写入**，
       两台设备也就不会为同一批块各写一份自己的值。
       这是多端同步不冲突的第一道闸门：没有东西可写，就没有东西可冲突。 */
    _attrsMatch(target, existing) {
      for (const key of Object.keys(target)) {
        const want = String(target[key] == null ? "" : target[key]);
        const cur = existing[key] == null ? "" : String(existing[key]);
        if (want !== cur) return false;
      }
      return true;
    }

    /* 为单个块写入或刷新属性。
       返回 tagged（新打标）/ unchanged（已是最新）/ failed（失败）。
       「已是最新」的判定是**全套属性**逐键比对，不是只看正文派生的那几个：
       updated / created 同样参与同步，只要目标值与现值有一处不同，
       这次写入就会改动文档，两端各写一份就会在同步时打起来。 */
    async _tagBlock(blockId, info, date) {
      if (!this._validId(blockId)) return "failed";
      let existing = {};
      try {
        const resp = await this._request("/api/attr/getBlockAttrs", {
          id: blockId,
        });
        existing = resp.data && typeof resp.data === "object" ? resp.data : {};
      } catch (e) {
        return "failed";
      }
      const target = this._tagAttrs(blockId, info, date, existing);
      /* 已经一模一样 → 一个字都不写。 */
      if (this._attrsMatch(target, existing)) return "unchanged";
      try {
        await this._request("/api/attr/setBlockAttrs", {
          id: blockId,
          attrs: target,
        });
        return "tagged";
      } catch (e) {
        return "failed";
      }
    }

    /* 同一文档内的写操作串行执行，返回本次任务结果 */
    _serial(docId, task) {
      const prev = this._serialQueues.get(docId) || Promise.resolve();
      const next = prev.then(task);
      this._serialQueues.set(
        docId,
        next.then(
          () => {},
          () => {}
        )
      );
      return next;
    }

    /* ===================== 间隔属性同步 ===================== */

    /* 「间隔属性」开关是否打开（默认关，默认值在 onload 里补） */
    _intervalAttrOn() {
      return !!(this.data && this.data.intervalAttrs);
    }

    /* 「间隔显示」开关是否打开（默认开，默认值在 onload 里补）。
       只决定要不要往 head 里注入那段角标 CSS，与属性写入无关。 */
    _intervalBadgeOn() {
      return !(this.data && this.data.intervalBadge === false);
    }

    /* —— 分页取全量：绕开内核 SQL 接口的默认行数上限 ——
       新版思源对**没有显式 LIMIT** 的语句按「设置 → 搜索 → 搜索结果显示数」
       （默认 64）截断，响应里带 `truncated: true`，返回的是前 N 行。
       一篇日记写到第 65 个段落之后，后半截的记录就整段查不到 ——
       间隔属性正是这样丢的：算出来的 recs 里根本没有那些块，
       自然也不会给它们写属性（连带旧值也清不掉）。
       带显式 LIMIT 的语句不走这道拦截，所以这里自己分页：每页 pageSize 条，
       取到不满一页为止。ORDER BY 由调用方给（blocks.id 即创建时间，天然稳定），
       否则 OFFSET 分页在无排序时可能重复 / 漏行。 */
    async _sqlAll(stmt, pageSize = 500) {
      const out = [];
      const step = pageSize > 0 ? pageSize : 500;
      /* 兜底上限：999 页 × 500 = 约 50 万行，正常文档远远到不了 */
      for (let page = 0; page < 999; page++) {
        const resp = await this._request("/api/query/sql", {
          stmt: `${stmt} LIMIT ${step} OFFSET ${page * step}`,
        });
        const rows =
          resp && resp.code === 0 && Array.isArray(resp.data) ? resp.data : [];
        for (const row of rows) out.push(row);
        if (rows.length < step) break;
      }
      return out;
    }

    /* 块 ID / 文档 ID → 所在文档（根块）ID。文档 ID 查自己，两种都兜住。 */
    async _rootIdOf(id) {
      try {
        const resp = await this._request("/api/query/sql", {
          stmt: `SELECT root_id FROM blocks WHERE id = '${id}' LIMIT 1`,
        });
        const rid =
          resp && resp.code === 0 && resp.data && resp.data[0]
            ? resp.data[0].root_id
            : "";
        return this._validId(rid) ? rid : "";
      } catch (e) {
        return "";
      }
    }

    /* 某个块是否住在同步冲突副本里（(Conflicted ...) / （冲突 ...））。
       所有「要写块属性」的入口都先过这一道：
       副本是思源合并失败留下的临时文件，插件只展示、不写入。 */
    async _isConflictBlock(id) {
      if (!this._validId(id)) return false;
      const rootId = await this._rootIdOf(id);
      if (!rootId) return false;
      const meta = await this._docMetaOf(rootId);
      return !!(meta && meta.conflict);
    }

    /* 计算一个文档里每条记录的「间隔」，然后**只渲染到界面上**，不写库。

       为什么不再写块属性：
         间隔 = 当前记录时间 − 上一条记录时间（或下一条 − 当前）。
         它依赖「同一天有哪些记录」这份上下文。两台设备离线期间各记各的，
         同一条 18:40 的记录，手机端看到的上一条是 17:12（算出 1时28分），
         Windows 端看到的是 17:53（算出 47分）—— 两端都为同一个块写 interval，
         值必然不同；思源做块级三方合并时判成「同一块被改成不同值」，
         无法自动合并，于是整篇生成 Conflicted 副本。

       所以这里把间隔彻底改成**派生视图**：
         · 数据源仍是文档里的记录（内容 / 时间，随文档正常同步）；
         · 算出结果挂到 DOM 的 data-tt-interval 上，由 CSS 显示；
         · 不 setBlockAttrs、不写 interval 属性 —— 同步文档里没有这个值，
           也就没有可冲突的第二份值。
       代价是间隔只在打开文档时可见（跟时间轴、表格里的「间隔」列一样），
       主题 / 代码片段若想拿它做样式，请改用 [data-tt-interval]。

       传文档 ID；块 ID 由调用方先归到根。 */
    async _syncIntervalAttrs(rootId) {
      /* 显示与「旧属性兼容」是两个独立开关：
         关掉角标但打开兼容时，仍然要更新旧块属性；两个都关才完全跳过。 */
      if (
        (!this._intervalBadgeOn() && !this._intervalAttrOn()) ||
        !this._validId(rootId)
      ) {
        return;
      }
      let rows = [];
      try {
        /* 必须走 _sqlAll 分页：无 LIMIT 的语句会被内核按默认 64 行截断，
           长日记后半截的记录会整段漏算（见 _sqlAll 的注释）。 */
        rows = await this._sqlAll(
          `SELECT id, content FROM blocks WHERE root_id = '${rootId}' AND type = 'p' ORDER BY id`
        );
      } catch (e) {
        return;
      }
      const toMin = (t) => {
        const m = String(t || "").match(/^(\d{1,2}):(\d{2})$/);
        if (!m) return null;
        const h = Number(m[1]);
        const mi = Number(m[2]);
        if (!(h >= 0 && h <= 23) || !(mi >= 0 && mi <= 59)) return null;
        return h * 60 + mi;
      };
      const recs = rows
        .map((r) => {
          const info = parseLine(r.content || "");
          return info
            ? { id: r.id, min: toMin(info.time), time: info.time, type: info.type }
            : null;
        })
        .filter((x) => x && x.min !== null)
        /* 同分钟的先后无所谓，但要有个确定的次序 —— 以块 ID 决胜负 */
        .sort((a, b) => a.min - b.min || (a.id < b.id ? -1 : 1));
      /* 间隔口径 = 时间计算模式 + 类型统计口径（_typeStatRole），
         与时间轴 / 表格 / 统计共用同一份算法，本函数不另算一套：
         end（默认）当前 − 上一条；start 下一条 − 当前。
         「只记录」的类型整条退出这条链（间隔一律留空），「起点」是断点 ——
         没有邻居（第一条 / 最后一条）、邻居是断点、或间隔非正 → 空串 = 不该有这个属性 */
      const mode = this._timeCalcMode();
      const roles = recs.map((x) => this._typeStatRole(x.type));
      const chain = [];
      roles.forEach((r, i) => {
        if (r !== "off") chain.push(i);
      });
      /* 先全部按「没有间隔」铺底：只记录的那几条天然就落在这个底上 */
      const want = new Map();
      recs.forEach((x) => want.set(x.id, ""));
      for (let k = 0; k < chain.length; k++) {
        const i = chain[k];
        let dur = null;
        if (mode === "start") {
          const j = k + 1 < chain.length ? chain[k + 1] : -1;
          /* 下一条是「起点」：这一段被断点截掉 */
          if (j >= 0 && roles[j] !== "anchor") dur = recs[j].min - recs[i].min;
        } else {
          /* 本条是「起点」：跨过它的那一段不算 */
          if (k > 0 && roles[i] !== "anchor") {
            dur = recs[i].min - recs[chain[k - 1]].min;
          }
        }
        want.set(recs[i].id, dur !== null && dur > 0 ? fmtDurText(dur) : "");
      }
      /* 只改 DOM：把算好的间隔挂到对应块上，由 _ensureIntervalStyle 的
         [data-tt-interval] 规则显示。没有对应 DOM 的块（文档没打开）直接跳过，
         等下次打开时再算 —— 反正不落库，不存在「必须补写」的问题。 */
      this._intervalViewCache.set(rootId, want);
      /* 「间隔显示」关掉时，不要往 DOM 上挂运行时标记：
         否则它会压掉旧属性的兜底（:not([data-tt-interval])），
         用户只开兼容开关反而看不到任何角标。 */
      if (this._intervalBadgeOn()) {
        /* 先清掉「曾经是记录、现在已经不是」的旧标记：
           用户把某行改成普通文本后，它不在 want 里，若不清理，
           data-tt-interval 会一直留在节点上，角标看起来像没更新。 */
        const editor = Array.from(
          document.querySelectorAll(".protyle-wysiwyg")
        ).find((el) => this._docIdOf(el) === rootId);
        if (editor) {
          editor
            .querySelectorAll(`[${INTERVAL_VIEW_ATTR}], [${INTERVAL_NONE_ATTR}]`)
            .forEach((n) => {
              const id = n.getAttribute("data-node-id") || "";
              if (want.has(id)) return;
              n.removeAttribute(INTERVAL_VIEW_ATTR);
              n.removeAttribute(INTERVAL_NONE_ATTR);
            });
        }
        for (const [blockId, text] of want) {
          const nodes = document.querySelectorAll(
            `.protyle-wysiwyg [data-node-id="${cssAttrValue(blockId)}"]`
          );
          nodes.forEach((n) => {
            if (text) {
              n.setAttribute(INTERVAL_VIEW_ATTR, text);
              n.removeAttribute(INTERVAL_NONE_ATTR);
            } else {
              /* 显式标记「已计算、当前没有间隔」，用来压掉旧属性的兜底显示。
                 不能写空 data-tt-interval：空值的 attr() 仍会占位，
                 还会让内核 ::after 上的空格重新显形。 */
              n.removeAttribute(INTERVAL_VIEW_ATTR);
              n.setAttribute(INTERVAL_NONE_ATTR, "");
            }
          });
        }
      }
      /* 兼容开关：极少数主题 / 片段仍在读旧块属性，用户可以手动打开。
         默认关闭 —— 这段一旦开启，就把「派生值」重新写回同步文档，
         两台设备离线期间看到不同邻条时仍会生成冲突副本。
         除非明确知道自己需要它，否则不要打开。 */
      if (!this._intervalAttrOn()) return;
      /* 冲突副本只读：兼容开关只对正常文档生效。
         副本里往往有比原文更全的记录，但它是待合并的临时文件；
         再往里写 custom-*-interval，下一次同步只会把分歧继续放大。 */
      const rootMeta = await this._docMetaOf(rootId);
      if (rootMeta && rootMeta.conflict) return;
      const aInterval = this._attr(LIFELOG_INTERVAL_KEY);
      const aDone = this._attr(TASK_DONE_KEY);
      const have = new Map();
      const haveDone = new Map();
      try {
        const attrs = await this._sqlAll(
          `SELECT a.block_id AS bid, a.value AS value ` +
            `FROM attributes a INNER JOIN blocks b ON b.id = a.block_id ` +
            `WHERE b.root_id = '${rootId}' AND a.name = '${aInterval}' ORDER BY a.block_id`
        );
        const dones = await this._sqlAll(
          `SELECT a.block_id AS bid, a.value AS value ` +
            `FROM attributes a INNER JOIN blocks b ON b.id = a.block_id ` +
            `WHERE b.root_id = '${rootId}' AND a.name = '${aDone}' ORDER BY a.block_id`
        );
        for (const row of attrs) {
          have.set(row.bid, String(row.value == null ? "" : row.value));
        }
        for (const row of dones) {
          haveDone.set(row.bid, String(row.value == null ? "" : row.value));
        }
      } catch (e) {
        /* 查不到就当全空，走全量写 */
      }
      for (const [blockId, text] of want) {
        const cur = have.get(blockId) || "";
        if (text === "" ? !cur : cur === text) continue;
        try {
          const attrs = { [aInterval]: text };
          if (haveDone.get(blockId)) attrs[aDone] = haveDone.get(blockId);
          await this._request("/api/attr/setBlockAttrs", {
            id: blockId,
            attrs,
          });
        } catch (e) {
          console.warn(`${NAME}：写间隔属性失败`, e);
        }
      }
    }

    /* 记录有变动后调这个：800ms 防抖后走该文档的串行队列做一次同步。
       传块 ID 或文档 ID 都行（统一归到根再排队，保证与打标同一把锁）。
       id 不合法就直接返回 —— 所有记录路径都可以无脑调，不增加判断成本。 */
    _scheduleIntervalSync(id) {
      if (!this._validId(id)) return;
      const prev = this._intervalSyncTimers.get(id);
      if (prev) clearTimeout(prev);
      const timer = setTimeout(() => {
        this._intervalSyncTimers.delete(id);
        (async () => {
          const root = await this._rootIdOf(id);
          if (!root) return;
          /* 文档没打开时没必要算：间隔是运行时视图，算完也没地方显示。
             等它被打开时 _watchEditors 会再触发一次。 */
          const open = Array.from(
            document.querySelectorAll(".protyle-wysiwyg")
          ).some((el) => this._docIdOf(el) === root);
          if (!open) {
            this._intervalViewCache.delete(root);
            return;
          }
          await this._serial(root, () => this._syncIntervalAttrs(root));
        })().catch((e) => console.warn(`${NAME}：同步间隔属性失败`, e));
      }, INTERVAL_SYNC_DELAY);
      this._intervalSyncTimers.set(id, timer);
    }

    /* 把缓存里的间隔重贴到当前 DOM（不查库）。
       思源在滚动加载、撤销重做、切换视图时会重建段落节点，
       重建出来的节点上没有 data-tt-interval —— 表现就是角标闪一下没了。
       这里只做「有缓存就贴」，开销是几次属性写入，可以放心频繁调用。 */
    _paintIntervalFromCache(docId) {
      if (!this._intervalBadgeOn() || !this._validId(docId)) return;
      const want = this._intervalViewCache.get(docId);
      if (!want || !want.size) return;
      const editor = Array.from(
        document.querySelectorAll(".protyle-wysiwyg")
      ).find((el) => this._docIdOf(el) === docId);
      if (!editor) return;
      want.forEach((text, blockId) => {
        const node = editor.querySelector(
          `[data-node-id="${cssAttrValue(blockId)}"]`
        );
        if (!node) return;
        if (text) {
          if (node.getAttribute(INTERVAL_VIEW_ATTR) !== text) {
            node.setAttribute(INTERVAL_VIEW_ATTR, text);
          }
          if (node.hasAttribute(INTERVAL_NONE_ATTR)) {
            node.removeAttribute(INTERVAL_NONE_ATTR);
          }
        } else {
          if (node.hasAttribute(INTERVAL_VIEW_ATTR)) {
            node.removeAttribute(INTERVAL_VIEW_ATTR);
          }
          if (!node.hasAttribute(INTERVAL_NONE_ATTR)) {
            node.setAttribute(INTERVAL_NONE_ATTR, "");
          }
        }
      });
    }

    /* 重渲染后补贴（防抖）：MutationObserver 一次重排会来一大批节点，
       合并成一次贴标签，避免每条都查一遍 DOM。 */
    _scheduleIntervalPaint(docId) {
      if (!this._validId(docId) || !this._intervalBadgeOn()) return;
      if (!this._intervalViewCache.has(docId)) return;
      const prev = this._intervalPaintTimers.get(docId);
      if (prev) clearTimeout(prev);
      const timer = setTimeout(() => {
        this._intervalPaintTimers.delete(docId);
        this._paintIntervalFromCache(docId);
      }, 120);
      this._intervalPaintTimers.set(docId, timer);
    }

    /* 切换时间计算模式 / 改动类型统计口径后，把已打开的文档重算一遍。
       注意：这里不再扫描全库、也不再写任何块属性 —— 间隔是运行时视图，
       只有「当前看得见的文档」需要重算；看不见的等打开时自然刷新。
       顺序跑，避免同一篇文档被并发读写穿插。 */
    async _backfillIntervalAttrs() {
      if (this._intervalBackfilling) return;
      this._intervalBackfilling = true;
      try {
        /* 只重算当前打开的编辑器所属文档 */
        const rids = new Set();
        document
          .querySelectorAll(".protyle-wysiwyg")
          .forEach((editor) => {
            const rid = this._docIdOf(editor);
            if (this._validId(rid)) rids.add(rid);
          });
        for (const rid of rids) {
          if (!this._intervalBadgeOn() && !this._intervalAttrOn()) break;
          try {
            await this._serial(rid, () => this._syncIntervalAttrs(rid));
          } catch (e) {
            console.warn(`${NAME}：重算记录间隔失败`, e);
          }
        }
      } finally {
        this._intervalBackfilling = false;
      }
    }

    /* ===================== 时间戳归一化（多端同步修复） ===================== */

    /* 把历史上用「本机墙上时钟」写下的 updated 换成确定性值。

       为什么需要这一步：老版本给同一条记录写的是**打标那台设备**的时间戳。
       手机端 12:42:49、Windows 端 12:56:17 —— 同一块，两端值不同。
       块属性是随 .sy 文档同步的，同步时思源做块级三方合并，
       同一块两端改成不同值 → 合不了 → 整篇生成 Conflicted 文档。
       换成由记录自身派生的值之后，两台设备算出来**完全一样**，
       各自写一次就把历史分歧抹平，之后再也不会为这件事起冲突。

       这个过程是幂等的：值已经一致时一个字节都不写。
       所以没有「已归一化」开关 —— 开关本身要存进 data.json，
       那也是一份要同步的文件，两端各写各的又会变成新的分歧源。
       不如每次启动扫一遍，扫到没差异就什么都不做。 */
    async _normalizeStampAttrs() {
      if (this._normalizing) return;
      this._normalizing = true;
      try {
        const aDate = this._attr("date");
        const aTime = this._attr("time");
        const aUpd = this._attr("updated");
        const aCre = this._attr("created");
        let rows = [];
        try {
          /* 捞这一族属性（分页取全量），只用到其中四个键。
             为什么用 LIKE 而不是 `a.name IN (...)`：
             内核对带 IN / OR 的语句会按「设置 → 搜索 → 搜索结果显示数」
             截到 64 行（实测：LIMIT 500 也只回 64 行，而且 truncated 标志
             还是 false，看不出来）；带显式 LIMIT 的单等值或 LIKE 才不被截。
             这条坑踩过一次就够了，写在这里免得下一个人再踩。 */
          rows = await this._sqlAll(
            `SELECT a.block_id AS bid, a.name AS name, a.value AS value, ` +
              `b.root_id AS rid ` +
              `FROM attributes a INNER JOIN blocks b ON b.id = a.block_id ` +
              `WHERE a.name LIKE 'custom-${this._attrPfx()}-%' ` +
              `ORDER BY a.block_id`
          );
        } catch (e) {
          return;
        }
        if (!rows.length) return;
        const byBlock = new Map();
        const blockRoot = new Map();
        for (const row of rows) {
          if (!byBlock.has(row.bid)) byBlock.set(row.bid, {});
          byBlock.get(row.bid)[row.name] = String(
            row.value == null ? "" : row.value
          );
          if (row.rid) blockRoot.set(row.bid, row.rid);
        }
        /* 同一个文档只判一次「是不是冲突副本」，不逐块发请求。 */
        const rootConflict = new Map();
        let fixed = 0;
        for (const [bid, attrs] of byBlock) {
          /* 冲突副本只读：全库扫描会路过副本里的块，不能顺手把它们的
             updated / created 改写掉 —— 副本是待合并的临时文件，
             任何写入都会在下次同步时继续放大分歧。 */
          const rootId = blockRoot.get(bid) || "";
          if (!rootId) continue;
          if (!rootConflict.has(rootId)) {
            const rootMeta = await this._docMetaOf(rootId);
            rootConflict.set(rootId, !!(rootMeta && rootMeta.conflict));
          }
          if (rootConflict.get(rootId)) continue;
          const target = {};
          /* updated → 这条记录自身的发生时刻（文档日期 + 记录时间）。
             日期 / 时间取这一块**已有**的属性（它们已经同步过去了，两端一致），
             不重新解析正文 —— 少一个可能分叉的来源。
             万一日期 / 时间属性缺失（老版本或手工改过），就退回「块创建时刻」：
             反正要的是一个**确定性**值，绝不能把墙上时钟留在同步文档里。 */
          const stamp = recordStamp(attrs[aDate], attrs[aTime]) || idPrefixDateTime(bid);
          if (stamp && attrs[aUpd] !== stamp) target[aUpd] = stamp;
          /* created 统一用「块 ID 派生的创建时刻」。
             老版本写的是打标那台设备的墙上时钟 —— 同步之后两端确实一样，
             但「一台有、一台没有」的时候（同步还没走到的那几分钟），
             没有的那台会补一个自己的值，两边就对不上了。
             统一改成块创建时刻（块 ID 随文档同步，处处相同），这个洞就没有了。 */
          const created = idPrefixDateTime(bid);
          if (created && attrs[aCre] !== created) target[aCre] = created;
          if (!Object.keys(target).length) continue;
          try {
            /* 只写要改的那两个键：setBlockAttrs 是 merge（实测），
               少写少碰 —— 也就不可能和间隔同步 / 重新打标互相覆盖。 */
            await this._request("/api/attr/setBlockAttrs", {
              id: bid,
              attrs: target,
            });
            fixed++;
          } catch (e) {
            console.warn(`${NAME}：归一化块属性失败`, e);
          }
        }
        if (fixed) {
          showMessage(
            `${NAME}：已归一化 ${fixed} 条记录的时间戳（多端同步不会再冲突）`
          );
        }
      } finally {
        this._normalizing = false;
      }
    }

    /* ===================== DOM 自动识别 ===================== */

    /* 从段落向上定位所在文档 ID */
    _docIdOf(node) {
      const protyle = node.closest
        ? node.closest(".protyle")
        : null;
      if (!protyle) return "";
      const inst = protyle.protyle;
      if (inst && inst.block && this._validId(inst.block.rootID)) {
        return inst.block.rootID;
      }
      const title = protyle.querySelector(".protyle-title");
      const id = title && title.getAttribute("data-node-id");
      return this._validId(id) ? id : "";
    }

    /* 段落是不是落在「思维导图视图 / 思维导图块」里。
       这个范围要整段跳过、一点都不碰 —— 原因是思源给脑图节点的编辑做了一条
       「进入编辑那一刻，节点块的 outerHTML 快照」校验：保存前如果节点的
       outerHTML 变了，就认定内容被外部改过，弹「内容已更新，请重新编辑」
       并放弃这一次输入（思源源码 app/src/protyle/render/listMindmap/editor.ts
       里的 nodeContent() / comparableContent() 对比 + listMindmapStale 文案）。
       而我们给段落加的类名（tt-hit / tt-nomark）和内联变量（--tt-c）都会进
       outerHTML，于是打字打到一半就被判成「内容已更新」，表现就是输入发卡、
       回车换行后报错；同理，往脑图节点的块上写记录属性也会触发同一条判定。
       所以脑图范围里一律不上色、不打标、不写属性 —— 反正节点预览是源块的克隆，
       类名和块属性都会照旧带过去，样式表照样给容器里的 .protyle-wysiwyg
       段落上色，看起来和列表视图一致，只是不再由脚本现场改 DOM。
       注意范围记号两代不同名（见 LIST_MINDMAP_SELECTOR），两代都要认。 */
    _isInListMindmap(node) {
      return !!(
        node &&
        typeof node.closest === "function" &&
        node.closest(LIST_MINDMAP_SELECTOR)
      );
    }

    _clearMark(p) {
      /* 脑图范围一次 DOM 都不改（原因见 _isInListMindmap） */
      if (this._isInListMindmap(p)) return;
      p.classList.remove("tt-hit");
      /* 段落上可能仍留着记录类型属性，而样式表会照属性直接上色
         （这是「刷新即显示」的来源），所以范围外或不再命中的段落
         要用这个类把属性选择器压掉。属性本身不删 —— 数据不丢，只是不再显示。 */
      p.classList.add("tt-nomark");
      /* 清理旧版本残留的内联变量：颜色现在由样式表按块属性给出 */
      p.style.removeProperty("--tt-c");
    }

    /* 命中记录行格式时只打一个类名，颜色交给样式表的属性选择器 */
    _applyMark(p) {
      /* 脑图范围一次 DOM 都不改（原因见 _isInListMindmap） */
      if (this._isInListMindmap(p)) return;
      p.classList.remove("tt-nomark");
      p.classList.add("tt-hit");
    }

    /* 当前生效的下划线线宽（px），默认 0.75；0 = 无（不画线） */
    _lineWidth() {
      return normLineWidth(this.data && this.data.markLineWidth);
    }

    /* 当前生效的记录行底色深浅（0 到 10 的整数），0 表示关闭 */
    _bgOpacity() {
      return normBgOpacity(this.data && this.data.markBgOpacity);
    }

    /* 当前生效的时间计算模式：end 结束模式（默认）/ start 开始模式 */
    _timeCalcMode() {
      return normTimeMode(this.data && this.data.timeCalcMode);
    }

    /* 当前生效的「添加记录时的类型列表」显示方式：
       all 全部类型（默认，配置全量 + 记录补充）/ config 仅配置类型 / used 仅用过的类型 */
    _pickTypeMode() {
      return normPickTypeMode(this.data && this.data.pickTypeMode);
    }

    /* 按当前前缀与类型配色，生成「块属性 到 --tt-c」的映射规则，形如：
         .protyle-wysiwyg [data-type="NodeParagraph"][custom-lifelog-type="学习"] { --tt-c: #95de64; }
       前缀与颜色都可配置，所以这里动态生成，而不是写死在 index.css。
       同名类型以首次出现的配色为准，与 _colorOf 的查找顺序保持一致。
       --tt-c 缺失时的兜底用插件默认类型色，不要用主题主色 ——
       在类型管理里删掉某个类型后，文档里它的历史记录会匹配不到规则，
       用主题主色会让它们突然变成思源的主题蓝，看着像配色出错。 */
    _ensureMarkStyle() {
      if (typeof document === "undefined" || !document.head) return;
      let el = document.getElementById(MARK_STYLE_ID);
      if (!el) {
        el = document.createElement("style");
        el.id = MARK_STYLE_ID;
        document.head.appendChild(el);
      }
      const attr = this._attr("type");
      const seen = new Set();
      const bg = this._bgOpacity();
      const lineW = this._lineWidth();
      /* 线宽选「无」时，线色直接给 transparent —— 内阴影即使宽度为 0 也仍然
         声明着，压成透明最稳，不依赖浏览器怎么处理 0 尺寸的内阴影。 */
      const noLine = !(lineW > 0);
      const rules = [
        /* 线宽、线色与底色由设置里的「下划线粗细」「记录底色」决定；
           底色档位为 0（关闭）时输出 transparent，等价于不上底色，底边线不受影响；
           线宽为「无」时线色压成 transparent，标记本身照旧（属性不删、底色照上，
           各视图也不受影响）—— 与别的插件同开时不会再叠出一条粗线。
           选择器同时覆盖两种情况：
           1) .tt-hit —— JS 即时打标，用于「刚输入、块属性还没写进库」的那一瞬间；
           2) 带记录类型属性的段落 —— 思源渲染文档时属性就已经在 DOM 上了，
              靠它让下划线与文字同时出现，不必等异步扫描补标
              （否则刷新后会先有文字、过一会儿才浮出下划线）。
           范围外的段落由 JS 挂 .tt-nomark 压掉；属性本身不删，数据不丢。 */
        [
          `.protyle-wysiwyg [data-type="NodeParagraph"].tt-hit,`,
          `.protyle-wysiwyg [data-type="NodeParagraph"][${attr}]:not(.tt-nomark) {`,
          `  --tt-line-w: ${noLine ? 0 : lineW}px;`,
          /* 线色混的是**主题背景**而不是 transparent。
             混 transparent 得到的是「半透明色」，最终颜色取决于它下面压着
             什么：底色档位一改、鼠标悬停把底色加深、选中加深，线都会跟着
             亮一档 —— 用户看到的就是「鼠标一划过下划线就发光」。
             混背景色得到的是**实色**，与底下铺什么无关：底色怎么变、悬停
             怎么加深，线始终是同一个像素值。观感与原来几乎一致
             （60% 类型色叠在主题背景上，本来就是这个结果）。 */
          `  --tt-line: ${
            noLine
              ? "transparent"
              : `color-mix(in srgb, var(--tt-c, ${DEFAULT_TYPE_COLOR}) ${MARK_LINE_MIX}%, var(--b3-theme-background))`
          };`,
          `  --tt-bg: ${
            bg > 0
              ? `color-mix(in srgb, var(--tt-c, ${DEFAULT_TYPE_COLOR}) ${bg}%, transparent)`
              : "transparent"
          };`,
          `  background-color: var(--tt-bg, transparent);`,
          `  border-radius: 6px;`,
          `  box-shadow: inset 0 calc(-1 * var(--tt-line-w, 0.75px)) 0 0 var(--tt-line, transparent);`,
          `}`,
        ].join("\n"),
      ];
      for (const g of this.data.typeGroups || []) {
        for (const it of g.items || []) {
          if (!it || !it.name || seen.has(it.name)) continue;
          const color =
            safeColor(it.color) || safeColor(g.color) || DEFAULT_TYPE_COLOR;
          seen.add(it.name);
          rules.push(
            `.protyle-wysiwyg [data-type="NodeParagraph"][${attr}="${cssAttrValue(
              it.name
            )}"] { --tt-c: ${color}; }`
          );
        }
      }
      /* ★ 收编内核的「悬停 / 选中」高亮覆盖层 ★
         ------------------------------------------------------------------
         现象：鼠标移到记录行上时，只有下划线的颜色会亮一档，块底色和文字
         都不变 —— 看着像下划线自己在「发光」。

         原因不在我们的线色上，在内核那层覆盖物：
           内核给块挂 .protyle-wysiwyg--hl / --select / --select-mode 时，
           会给**块的 ::after** 生成一层
             position:absolute; width:100%; height:100%; z-index:3;
             background-color: 主题主色浅档（半透明）
           盖在整块之上。我们的下划线是 box-shadow inset 画的，正好压在这
           层之下，于是被那层半透明色「洗」了一遍：线的等效不透明度从 60%
           被抬到视觉上更亮的一档；而块自身的 background-color 在这层下面，
           只有 3% 的淡底，被盖住后几乎看不出变化 —— 这就是「只有线变亮」
           的全部来由。

         修法：把这层覆盖物按回行内流、抽掉底色与描边，等于让它不存在；
         悬停 / 选中的反馈改由下面几条规则用**同一支类型色**给底色加深：
           · 下划线颜色恒定，不会再随鼠标忽明忽暗；
           · 底色加深与原有的淡底同源，观感连续，仍是「与背景融合」。

         两处必须让路：
           ① 不能写 content —— 「记录间隔」角标同样挂在块 ::after 上
              （见 _ensureIntervalStyle ②），改 content 会把角标顶掉。
              所以只收编盒模型与配色，content 保持内核 / 角标自己写的值。
           ② 不能碰拖拽 —— 内核的插入落点线也画在块 ::after 上
              （dragover__top--sibling 等），收编了就看不清拖到哪了，
              选择器里统一排除带 dragover 的块。 */
      const markRows = [
        `.protyle-wysiwyg [data-type="NodeParagraph"].tt-hit`,
        `.protyle-wysiwyg [data-type="NodeParagraph"][${attr}]:not(.tt-nomark)`,
      ];
      /* 注意：这里返回**数组**，由调用处统一 join。
         早先写成「每个状态返回一个已经 join 过多行的字符串」，再在末尾拼
         ::after —— 结果只有最后一个选择器带上了 ::after，前面几条变成了
         直接选中块本体，会把块的下划线一起清掉。选择器必须一条一条拼。 */
      const stateSel = (state) =>
        markRows.map((s) => `${s}:not([class*="dragover"])${state}`);
      const stateAll = [
        ...stateSel(".protyle-wysiwyg--hl"),
        ...stateSel(".protyle-wysiwyg--select"),
        ...stateSel(".protyle-wysiwyg--select-mode"),
      ];
      rules.push(
        [
          `${stateAll.map((s) => `${s}::after`).join(",\n")} {`,
          `  position: static !important;`,
          `  width: auto !important;`,
          `  height: auto !important;`,
          `  z-index: auto !important;`,
          `  background-color: transparent !important;`,
          `  box-shadow: none !important;`,
          `  outline: none !important;`,
          `}`,
        ].join("\n")
      );
      /* 没有间隔角标的记录行，::after 上没有任何要显示的内容（内核只塞了
         一个空格），直接关掉最干净：既不会因为那枚空格多出半个行高，
         也不受主题给 ::after 加的描边影响。带角标的行必须留着。
         注意：data-tt-nointerval 表示「已经算过、当前没有间隔」，
         它的 ::after 同样应该隐藏；旧属性兜底的选择器在
         _ensureIntervalStyle 里另外排除了这个标记，两者不要混用。
         历史 custom-*-interval 只在兼容开关打开时才算「有角标」：
         默认关闭时这些旧值已经过期，继续给它们留 ::after 只会多出空位。 */
      const intervalAttr = this._attr(LIFELOG_INTERVAL_KEY);
      const legacyOn = this._intervalAttrOn();
      /* 两组选择器分别处理两种「没有运行时值」的情况：
         ① 明确算过、当前没有间隔（data-tt-nointerval）：无论旧属性在不在，
            都必须隐藏 —— 旧属性可能是过期的，不能让它借 ::after 重新露出来；
         ② 还没算过（既没有 data-tt-interval 也没有 data-tt-nointerval）：
            兼容关闭时一律隐藏；兼容打开时，只有旧属性也不存在才隐藏。 */
      const hideNoInterval = stateAll.map(
        (s) =>
          `${s}:not([${INTERVAL_VIEW_ATTR}])[${INTERVAL_NONE_ATTR}]::after`
      );
      const hideUncomputed = stateAll.map(
        (s) =>
          `${s}:not([${INTERVAL_VIEW_ATTR}]):not([${INTERVAL_NONE_ATTR}])${
            legacyOn ? `:not([${intervalAttr}])` : ""
          }::after`
      );
      rules.push(
        [
          `${[...hideNoInterval, ...hideUncomputed].join(",\n")} {`,
          `  display: none !important;`,
          `}`,
        ].join("\n")
      );
      /* 悬停 / 选中的底色：只比原底色高一档（+4 / +9 个百分点），
         观感是「这一行轻轻浮起来」，而不是扣一张色卡上去。
         底色设成「关闭」时也各留 5% / 10%，否则鼠标划过去毫无动静。 */
      const hoverBg = Math.max(bg + 4, 5);
      const selectBg = Math.max(bg + 9, 10);
      rules.push(
        [
          `${stateSel(".protyle-wysiwyg--hl").join(",\n")} {`,
          `  background-color: color-mix(in srgb, var(--tt-c, ${DEFAULT_TYPE_COLOR}) ${hoverBg}%, transparent);`,
          `}`,
        ].join("\n")
      );
      rules.push(
        [
          `${stateSel(".protyle-wysiwyg--select").join(",\n")},`,
          `${stateSel(".protyle-wysiwyg--select-mode").join(",\n")} {`,
          `  background-color: color-mix(in srgb, var(--tt-c, ${DEFAULT_TYPE_COLOR}) ${selectBg}%, transparent);`,
          `}`,
        ].join("\n")
      );
      /* 文档正文里的「已完成」：任务在日历里勾掉后，正文那行末尾也挂一枚小胶囊，
         与日历 / 时间轴 / 弹窗 / 表格是同一套反馈，四个地方看到的是同一个状态。

         为什么挂在**正文层**（div[contenteditable]）的 ::after 上，而不是块上：
           块的 ::after 已经被「记录间隔」角标占用了（见 _ensureIntervalStyle），
           两者都写在块上会互相顶掉，完成的任务就看不到间隔、或者反过来。
           正文层是另一个元素，天然不冲突。

         为什么用字面量 content 而不是 attr()：
           attr() 读的是**伪元素宿主自己**的属性，正文层上没有完成属性，
           写在正文层就读不到值；这里要显示的是固定文案，字面量正合适。

         为什么不会污染正文解析：
           伪元素内容不进 textContent，_handleParagraph 解析「时间 类型：内容」时
           看不到这枚胶囊，不会把「已完成」当成正文内容。

         颜色只取 --tt-c（块上按类型写过，会继承下来），
         所以类型色一改，胶囊跟着变，深浅主题都不用另写分支。 */
      /* 选择器按「任务类型」逐个拼：只有当这条记录的类型仍在任务名单里，
         才该显示「已完成」—— 否则把一个类型取消任务后，正文里它的历史记录
         还挂着胶囊，与日历里已经变回普通记录的状态对不上。
         一个任务类型都没配时整段不生成。 */
      const doneAttr = this._attr(TASK_DONE_KEY);
      const doneSel = this._taskTypes()
        .map(
          (t) =>
            `.protyle-wysiwyg [data-type="NodeParagraph"][${attr}="${cssAttrValue(
              t
            )}"][${doneAttr}="1"]:not(.tt-nomark)`
        )
        /* 每个选择器都要落到「正文层」上：胶囊挂在正文层的 ::after，
           display:inline 也得改正文层，否则 ::after 仍会另起一行。 */
        .map((sel) => `${sel} > div[contenteditable="true"]`);
      if (!doneSel.length) {
        el.textContent = rules.join("\n");
        return;
      }
      /* 正文层默认是块级盒，::after 会另起一行；改成行内盒它才跟在**最后一个字**
         后面（与间隔角标同一个理由，见 _ensureIntervalStyle ①）。
         这条只作用于「已完成的任务行」，不影响别的段落；
         间隔角标关掉时也照样成立 —— 两套样式互不依赖。 */
      rules.push(
        [
          `${doneSel.join(",\n")} {`,
          `  display: inline;`,
          `}`,
        ].join("\n")
      );
      rules.push(
        [
          `${doneSel.map((sel) => `${sel}::after`).join(",\n")} {`,
          `  content: "已完成";`,
          `  display: inline-block;`,
          `  margin-left: 6px;`,
          `  padding: 0 5px;`,
          `  border-radius: 4px;`,
          `  background: color-mix(in srgb, var(--tt-c, ${DEFAULT_TYPE_COLOR}) 14%, transparent);`,
          `  color: color-mix(in srgb, var(--tt-c, ${DEFAULT_TYPE_COLOR}) 62%, var(--b3-theme-on-background));`,
          `  font-size: 11px;`,
          `  line-height: 16px;`,
          `  vertical-align: 1px;`,
          `  white-space: nowrap;`,
          `  user-select: none;`,
          `  -webkit-user-select: none;`,
          `  pointer-events: none;`,
          `}`,
        ].join("\n")
      );
      el.textContent = rules.join("\n");
    }

    /* 间隔角标：把记录间隔贴到块正文右侧。
       这段显示原先由用户自己装一段 CSS 代码片段实现（「记录间隔显示片段 v5」），
       现在直接由插件注入 —— 装上就有，少维护一份东西，也不会因插件升级而失效。
       实现全程纯 CSS（::after + attr(属性名)）：浏览器只做 paint。
       反例：如果改成 JS 给每个块插一个角标元素，就是每条记录一次 DOM 写 + 一次重排，
       几百条记录就够卡了，而且文档每次重渲染都得重插一遍 —— 所以不这么做。
       值优先取运行时挂上的 data-tt-interval（由 _syncIntervalAttrs 现算），
       不再依赖块属性 —— 所以间隔不会随文档同步，也就不会成为冲突源。
       旧版本写下的 custom-<前缀>-interval 仍作为兜底：主题 / 代码片段若还在读它，
       打开文档时照样能看到值（但它只读，不再更新）。

       依赖：_intervalBadgeOn()（用户开关）。关掉就把整段样式撤掉；
       已写入的旧属性不动，数据不丢。 */
    _ensureIntervalStyle() {
      if (typeof document === "undefined" || !document.head) return;
      let el = document.getElementById(INTERVAL_STYLE_ID);
      /* 显示与兼容开关是「或」的关系：
         · 只要有一项要显示间隔，就得保留这段样式；
         · 两项都关才整段撤掉（不留任何 ::after 改动）。
         早先只认「间隔显示」，导致关掉角标、打开旧属性兼容时，
         属性照写但样式没了 —— 用户会以为兼容开关失效。 */
      if (!this._intervalBadgeOn() && !this._intervalAttrOn()) {
        if (el && el.parentNode) el.parentNode.removeChild(el);
        return;
      }
      if (!el) {
        el = document.createElement("style");
        el.id = INTERVAL_STYLE_ID;
        document.head.appendChild(el);
      }
      const attr = this._attr(LIFELOG_INTERVAL_KEY);
      const typeAttr = this._attr("type");
      /* 旧属性兜底只在兼容开关打开时输出。默认配置下历史
         custom-*-interval 仍留在文档里，但那是过期的派生值；
         继续参与显示会在增删条目后露出错误的旧数字。 */
      const legacyOn = this._intervalAttrOn();
      const legacySel = `[${attr}]:not([${INTERVAL_VIEW_ATTR}]):not([${INTERVAL_NONE_ATTR}])`;
      const viewSel = [
        `.protyle-wysiwyg div[${INTERVAL_VIEW_ATTR}]`,
        `.protyle-wysiwyg div.li[${INTERVAL_VIEW_ATTR}]`,
      ];
      const legacySelList = legacyOn
        ? [
            `.protyle-wysiwyg div${legacySel}`,
            `.protyle-wysiwyg div.li${legacySel}`,
          ]
        : [];
      /* 选择器列表 → 一条完整规则。空列表直接返回空数组，
         关掉兼容时旧属性规则整段消失。 */
      const cssRule = (selectors, decls) =>
        selectors.length
          ? [`${selectors.join(",\n")} {`, ...decls, `}`]
          : [];
      /* 「不是记录行」= 没有类型属性、也不是刚输入时的 .tt-hit。 */
      const notRecord = `:not([${typeAttr}]):not(.tt-hit)`;
      el.textContent = [
        /* ① 正文容器改成「行内盒」—— 角标才会跟在**最后一个字**后面。
           ------------------------------------------------------------------
           内核把段落正文装在一个**块级** div[contenteditable=true] 里
           （已核对安装目录 resources/stage/build/app/base.*.css：对
           [contenteditable=true] 只有 cursor / min-width，没有任何 display 规则）。
           挂在块上的 ::after 是块的最后一个子盒，其前面是一个块级盒 ——
           于是它只能另起一行（早期的 CSS 片段就是卡在这一步）。
           把正文改成 display:inline，父块的行内流就变成
           「…正文… + ::after」，角标自然落在**末行最后一个字**之后：
             · 单行、文字短 → 紧跟正文末尾（原有观感不变）；
             · 换行（长记录）→ 落到末行末尾，而不是被推到块的右边缘。
           早期实现用 display:flex 把角标提上来，代价是角标成了 flex 项：
           正文换行时占据整行宽度，角标只能贴在**块的右边缘**（用户反馈：
           「换行后间隔跑到最右边去了」）。行内流没有这个问题。
           只改 display，不碰 padding / 背景 —— 块的定位、底色、悬停高亮、
           编辑行为都不受影响。 .protyle-attr 在内核里是 position:absolute，
           本来就脱离文档流，不会插进正文和角标之间。
           覆盖范围：_syncIntervalAttrs 只往 type='p' 的块写属性，而段落块的正文
           一定是它的**直接子** div[contenteditable=true]（已用
           /api/block/getBlockDOM 核过真实 DOM），所以这一条就够，
           不必再区分 .p / .li / .sb 的嵌套差异。 */
        ...cssRule(
          [...viewSel, ...legacySelList].map(
            (s) => `${s} > div[contenteditable="true"]`
          ),
          [`  display: inline;`]
        ),
        /* ② 间隔角标：取属性值当文本，跟着行内正文走。
           ::after 必须留在**带属性的那个块**上 —— attr() 读的是伪元素宿主自己
           的属性，挂到正文那层就读不到值了（正文元素上没有这个属性）。
           靠 ① 把正文变成行内盒，这个 ::after 才落到文字末尾。
           列表项形态并列一条：内核 .li::before 已被项目符号/折叠线占用，
           同类伪元素规则容易互相压，抬一档特异性更稳。 */
        ...cssRule(
          viewSel.map((s) => `${s}::after`),
          [`  content: attr(${INTERVAL_VIEW_ATTR});`]
        ),
        /* 旧块属性的兜底：只在兼容开关打开、且没有运行时值 / 无间隔标记时生效。 */
        ...cssRule(
          legacySelList.map((s) => `${s}::after`),
          [`  content: attr(${attr});`]
        ),
        /* 两条 ::after 共用的盒模型 / 配色（分开写是因为 content 不同） */
        ...cssRule(
          [...viewSel, ...legacySelList].map((s) => `${s}::after`),
          [
            `  white-space: nowrap;`, // 值再长也保持单行，不会从「27分」中间断开
            `  pointer-events: none;`, // 鼠标事件穿透到块本体，少一点命中计算
            `  margin-left: 8px;`,
            `  font-size: 12px;`,
            `  color: var(--b3-theme-on-surface-light);`, // 用实色，省掉一层 alpha 合成
            /* ★★★ 收编内核「悬停/选中高亮框」规则的四个属性 ★★★
               内核有 .protyle-wysiwyg--hl::after / --select::after / --select-mode::after
               （特异性 0,1,1，语义：鼠标移到块把手 / 选中块时给 ::after 打底色），
               声明了 position:absolute / left:0 / top:0 / width:100% / height:100% +
               主色浅底。本规则特异性更高，凡我方声明过的属性一律压过；但若只声明
               content 系，这四个值就会穿透进来 —— position:absolute 把 ::after 拽出
               行内流，left/top:0 钉到块左上角，width/height:100% 撑成整块大小的箱子
               （块本身 position:relative），于是悬停瞬间出现一张绿色圆角卡片。
               显式收编这四值即可；只作用于本片段自己的伪元素，无副作用。 */
            `  position: static !important;`,
            `  width: auto !important;`,
            `  height: auto !important;`,
            `  background-color: transparent !important;`,
          ]
        ),
        /* ④ 角标占走 ::after 槽后，非记录行的块悬停就没有内核高亮底色了，补回来。
           记录行要跳过，且**不能只认 .tt-hit**：那个类只在「刚输入、属性还没入库」
           的那一小段时间挂着，刷新后记录行靠的是类型属性，身上并没有 .tt-hit。
           漏掉属性这一条，记录行悬停就会被这里的主色底盖住 —— 明明 _ensureMarkStyle
           已经按类型色算好了更淡的一档，却看不到，反馈也跟类型色对不上。
           所以按「有没有记录类型属性」来排除，两条路都盖住。 */
        `.protyle-wysiwyg div[${INTERVAL_VIEW_ATTR}]${notRecord}.protyle-wysiwyg--hl,`,
        `.protyle-wysiwyg div[${INTERVAL_VIEW_ATTR}]${notRecord}.protyle-wysiwyg--select,`,
        `.protyle-wysiwyg div[${INTERVAL_VIEW_ATTR}]${notRecord}.protyle-wysiwyg--select-mode {`,
        `  background-color: var(--b3-theme-primary-lightest) !important;`,
        `  border-radius: var(--b3-border-radius);`,
        `}`,
      ].join("\n");
    }

    /* 输入/换行时同步刷新段落的视觉标记（不发请求、不持久化属性），
       用来抵消 600ms 防抖带来的滞后。
       注意：这里必须一并判定「记录范围」—— 只按文本格式打标的话，
       范围外的文档会先亮起下划线与底色，等 _handleParagraph 判定完再消失，
       表现为「回车里闪一下」。 */
    _refreshVisualMark(p) {
      if (!p || typeof p.getAttribute !== "function") return;
      /* 脑图范围里的段落不动手：改了 outerHTML 会把思源的节点编辑判成
         「内容已更新，请重新编辑」（原因见 _isInListMindmap） */
      if (this._isInListMindmap(p)) return;
      /* 看的是「时间 类型：」有没有齐 —— 类型一敲定就算过关，不等内容写完。
         颜色当场按类型配置内联写上，所以下划线出现时就是对色，
         不会先落一个「未配置类型」的兜底灰、等属性入库再变。 */
      const typed = parseTypePrefix(p.textContent || "");
      if (!typed) {
        this._clearMark(p);
        return;
      }
      const inScope = this._inScopeCached(this._docIdOf(p));
      if (inScope === false) {
        this._clearMark(p);
        return;
      }
      /* inScope === null（元信息还在请求中）也先上色，
         交给稍后的 _handleParagraph 给出确定结果 */
      p.style.setProperty("--tt-c", this._colorOf(typed.type) || DEFAULT_TYPE_COLOR);
      p.classList.remove("tt-nomark");
      p.classList.add("tt-hit");
    }

    /* 处理一个段落：在「记录范围」内的文档中给命中的段落打标并加下划线。
       范围默认是「仅日记」，可在设置里放开到「指定笔记本」或「全部文档」。 */
    async _handleParagraph(p) {
      try {
        if (!p || typeof p.getAttribute !== "function") return;
        /* 脑图范围里的段落不处理：既不上色，也不写块属性 ——
           写属性同样会让思源判定「内容已更新，请重新编辑」（原因见 _isInListMindmap） */
        if (this._isInListMindmap(p)) return;
        const blockId = p.getAttribute("data-node-id");
        const docId = this._docIdOf(p);
        if (!this._validId(blockId) || !this._validId(docId)) return;

        const meta = await this._docMetaOf(docId);
        const raw = p.textContent || "";
        const info = parseLine(raw);
        const typed = parseTypePrefix(raw);
        /* 类型都还没敲定（或落到了记录范围外）就不该有标记 */
        if (!this._inScope(meta) || !typed) {
          this._clearMark(p);
          return;
        }
        this._applyMark(p);
        /* 类型敲定了、内容还没写：先只上色，不入库。
           没有内容就落库的话，侧栏里会冒出一条空的记录。 */
        if (!info) return;
        const state = await this._serial(docId, () =>
          this._tagBlock(blockId, info, meta.date)
        );
        if (state === "tagged") {
          /* 属性已经入库，颜色交给样式表的属性选择器，撤掉临时的内联值 */
          p.style.removeProperty("--tt-c");
          /* 这条记录的时间变了，本文档的间隔属性要跟着重算 */
          this._scheduleIntervalSync(docId);
          /* 光标还停在这一行就先不刷侧栏 —— 用户还在写，内容会一次次变，
             跟着刷就是一闪一闪；等他换行或移开光标再统一刷一次。 */
          if (this._isEditingParagraph(p)) this._pendingRefreshParas.add(p);
          else this._notifyRecordsChanged();
        }
      } catch (e) {
        console.warn(`${NAME}：处理段落失败`, e);
      }
    }

    /* 记录范围变化后重扫当前打开的编辑器：
       仍在范围内的段落会被打标，落到范围外的则清掉视觉标记
       （已写入的块属性不删，数据不丢，只是不再显示）。 */
    _rescanOpenEditors() {
      document
        .querySelectorAll('.protyle-wysiwyg [data-type="NodeParagraph"]')
        .forEach((p) => this._handleParagraph(p));
    }

    /* 对编辑器区域挂载观察器：打开文档先扫一遍，输入停顿后再处理 */
    _watchEditors() {
      if (this._watching) return;
      this._watching = true;

      /* 光标一动就看看有没有挂起的侧栏刷新要补（回车换行、点到别处都会触发）。
         回调头一句就是查集合大小，没挂起时开销可以忽略。 */
      if (!this._onSelectionChange) {
        this._onSelectionChange = () => this._flushPendingRefreshes();
        document.addEventListener("selectionchange", this._onSelectionChange);
      }

      const observeEditor = (editor) => {
        if (!editor || this._boundEditors.has(editor)) return;
        this._boundEditors.add(editor);

        /* 文档刚打开：先按「当前内容」算一次间隔，把 data-tt-interval 挂上。
           这是运行时视图，不写库；后续输入 / 增删会由下面的防抖再触发。 */
        const openDocId = this._docIdOf(editor);
        if (this._validId(openDocId)) this._scheduleIntervalSync(openDocId);

        editor.querySelectorAll('[data-type="NodeParagraph"]').forEach((p) => {
          /* 先同步过一遍，让首帧就接近终态：
             文本已经不符合记录格式的段落立即压掉（它身上可能还留着块属性，
             样式表照属性会画上下划线，等异步判定完再消失就是闪一下）；
             范围已判定的段落也能立刻定下来。属性在的段落由样式表直接着色。 */
          this._refreshVisualMark(p);
          this._handleParagraph(p);
        });

        let timer = null;
        const obs = new MutationObserver((mutations) => {
          const targets = new Set();
          /* 被删掉的段落里有没有「本来就带着记录属性」的：有的话说明列表里那条记录
             已经不存在了，得让它跟着消失。属性只剩在这一刻的 DOM 快照上，
             删除之后就查不到了，所以在这里就判掉。 */
          let removedRecord = false;
          for (const m of mutations) {
            /* 脑图范围内的变动一律略过：那是思源自己在维护节点预览与节点内嵌编辑器，
               我们既不该给它们打标，也不该把它们的增删当成「记录被删了」。
               这里判的是 m.target（变更发生的位置）而不是被增删的那个节点 ——
               节点被移走之后已经脱离文档，那时再 closest() 是认不出脑图容器的
               （脑图刷新节点时正是 replaceChildren，一批旧节点会当场失去父级）。 */
            if (this._isInListMindmap(m.target)) continue;
            if (m.type === "characterData") {
              let p = m.target;
              while (p && p !== editor) {
                if (
                  p.nodeType === 1 &&
                  p.matches &&
                  p.matches('[data-type="NodeParagraph"]')
                ) {
                  targets.add(p);
                  break;
                }
                p = p.parentElement;
              }
            } else if (m.type === "childList") {
              m.addedNodes.forEach((n) => {
                if (n.nodeType !== 1) return;
                if (n.matches && n.matches('[data-type="NodeParagraph"]')) {
                  targets.add(n);
                } else if (n.querySelectorAll) {
                  n.querySelectorAll('[data-type="NodeParagraph"]').forEach(
                    (q) => targets.add(q)
                  );
                }
              });
              m.removedNodes.forEach((n) => {
                if (n.nodeType !== 1 || !n.matches || !n.hasAttribute) return;
                if (
                  n.matches('[data-type="NodeParagraph"]') &&
                  n.hasAttribute(this._attr("type"))
                ) {
                  removedRecord = true;
                }
              });
            }
          }

          /* 记录被删掉了：列表和日历要跟着减一条；邻居的间隔也要重算
             （延迟 800ms 才查库 —— 删除要等内核落库，立刻查还会查到它） */
          if (removedRecord) {
            this._notifyRecordsChanged();
            this._scheduleIntervalSync(this._docIdOf(editor));
          }

          /* 待处理的段落累积起来，不要每来一批就把上一批丢掉 ——
             用户很可能是「敲完一行立刻回车」，回车带来的新变动会冲掉上一批，
             那一行就再也等不到上色。 */
          targets.forEach((p) => this._typingParas.add(p));
          /* 思源重渲染会重建段落节点、把 data-tt-interval 冲掉：
             这里顺手用缓存补贴一次（不查库），角标就不会闪一下没了。 */
          this._scheduleIntervalPaint(this._docIdOf(editor));

          /* 上色和落库都等停手再做：敲「12:27 学习：」这种半截内容时类型可能
             还没敲全，这会儿上色会先给一个兜底色、敲全了再变，看着就是跳一下。
             停手 1 秒再一起做 —— 此时类型已经定了，下划线一出现就是对色。 */
          clearTimeout(timer);
          timer = setTimeout(() => {
            const pending = Array.from(this._typingParas).filter((p) => p.isConnected);
            this._typingParas.clear();
            pending.forEach((p) => this._refreshVisualMark(p));
            pending.forEach((p) => this._handleParagraph(p));
          }, 1000);
        });
        obs.observe(editor, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        this._observers.push(obs);
      };

      const tryBind = () => {
        const editors = document.querySelectorAll(".protyle-wysiwyg");
        editors.forEach(observeEditor);
        if (editors.length === 0) {
          setTimeout(tryBind, 800);
          return;
        }
        const bodyObs = new MutationObserver((mutations) => {
          for (const m of mutations) {
            m.addedNodes.forEach((n) => {
              if (n.nodeType !== 1) return;
              if (n.matches && n.matches(".protyle-wysiwyg")) {
                observeEditor(n);
              } else if (n.querySelectorAll) {
                n.querySelectorAll(".protyle-wysiwyg").forEach(observeEditor);
              }
            });
          }
        });
        bodyObs.observe(document.body, { childList: true, subtree: true });
        this._observers.push(bodyObs);
      };

      tryBind();
    }

    /* ===================== 手动扫描 ===================== */

    /* 扫描当前打开文档中「记录范围内」的段落并打标 */
    async scanAndTag() {
      const allParas = Array.from(
        document.querySelectorAll(
          '.protyle-wysiwyg [data-type="NodeParagraph"]'
        )
      );
      if (allParas.length === 0) {
        showMessage(`${NAME}：未检测到打开的文档`);
        return;
      }
      /* 脑图范围里的段落不扫：扫描要写块属性，写到脑图节点的块上会让思源
         判定「内容已更新，请重新编辑」（原因见 _isInListMindmap） */
      const paragraphs = allParas.filter((p) => !this._isInListMindmap(p));
      if (paragraphs.length === 0) {
        showMessage(`${NAME}：当前文档的列表以思维导图显示，请先切回列表再扫描`);
        return;
      }

      const docIds = new Set();
      paragraphs.forEach((p) => {
        const docId = this._docIdOf(p);
        if (this._validId(docId)) docIds.add(docId);
      });

      let scopedDocs = 0;
      for (const docId of docIds) {
        const meta = await this._docMetaOf(docId);
        if (this._inScope(meta)) scopedDocs++;
      }
      if (scopedDocs === 0) {
        showMessage(`${NAME}：${this._scopeMissHint()}`);
        return;
      }

      let tagged = 0;
      let unchanged = 0;
      let failed = 0;
      /* 本次扫出新记录的文档：扫完各补一次间隔属性的同步 */
      const intervalDocs = new Set();
      for (const p of paragraphs) {
        const docId = this._docIdOf(p);
        if (!this._validId(docId)) continue;
        const meta = await this._docMetaOf(docId);
        if (!this._inScope(meta)) continue;
        const info = parseLine(p.textContent || "");
        if (!info) continue;
        this._applyMark(p);
        try {
          const state = await this._serial(docId, () =>
            this._tagBlock(p.getAttribute("data-node-id"), info, meta.date)
          );
          if (state === "tagged") {
            tagged++;
            intervalDocs.add(docId);
          } else if (state === "unchanged") unchanged++;
          else failed++;
        } catch (e) {
          failed++;
        }
      }
      if (intervalDocs.size) intervalDocs.forEach((d) => this._scheduleIntervalSync(d));
      /* 有新增或更新就顺带把 Dock 与日历刷一遍，省得用户再手点一次刷新 */
      if (tagged > 0) this._notifyRecordsChanged();
      const total = tagged + unchanged + failed;
      const summary =
        total === 0
          ? `轻迹：记录范围内未发现符合「时间 类型：内容」的记录`
          : `轻迹：处理 ${total} 条记录，新增 ${tagged} 条，已最新 ${unchanged} 条` +
            (failed > 0 ? `，失败 ${failed} 条` : "");
      showMessage(summary);
    }

  };
})();

