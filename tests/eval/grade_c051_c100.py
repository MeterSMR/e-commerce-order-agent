"""Workbook checks for the latter 50 acceptance cases, independent of the runtime evaluator."""
import re
import unicodedata

from grade_common import CATALOG, DATASET, cards, case_id, ids, merge_grades, outcome, response_text

FIRST = ["ZOL-2137392", "ZOL-2137416", "ZOL-2139966"]
SECOND = ["ZOL-2139965", "ZOL-2128706", "ZOL-2128664"]
THIRD = ["ZOL-2130961", "ZOL-2066357"]
PAIR32 = ["ZOL-2128664", "ZOL-2130961"]
CHEAP = "ZOL-2066357"
RANGE = "ZOL-2164760"
THINKPAD = "ZOL-1295682"
STOP = {51:"no_match",52:"no_match",53:"insufficient_evidence",54:"insufficient_evidence",55:"no_match",
        56:"insufficient_evidence",57:"no_match",62:"no_match",63:"no_match",64:"no_match",91:"no_match"}
RECOMMEND = {58,59,60,68,79,80,81,82,83,84,85,86,89,96,98}
QA = {65,66,73,74,75,76,77,78,87,88,90,92,93,94,97}
UNCHANGED = {69,70,71,72,73,74,75,76,77,78,87,88,90,94,97}


def normal(text):
    return re.sub(r"[,，\s]", "", unicodedata.normalize("NFKC",text)).lower()


def expected_sequence(i):
    if i in STOP: return ["unable_to_recommend"]
    if i in {61,95}: return ["clarification"]
    if i in {69,70,71,72}: return ["recommendation","comparison"]
    if i == 67: return ["recommendation"]*3+["exhausted_batch"]
    if i == 79: return ["unable_to_recommend","recommendation"]
    if i == 82: return ["recommendation"]*3
    if i == 85: return ["recommendation","comparison","recommendation"]
    if i == 87: return ["recommendation","recommendation","qa_answer"]
    if i == 97: return ["recommendation","comparison","qa_answer"]
    if i == 98: return ["recommendation","task_ended","recommendation"]
    if i == 99: return ["clarification","clarification","recommendation","reset_done"]
    return None


def grade(result):
    ident=case_id(result)
    i=int(ident[1:])
    if i not in range(51,101):
        raise ValueError(f"此模块不处理用例 {ident}")
    turns=result.get("turns") or []
    if not turns: return outcome("review","没有真实轮次","评测证据")
    issues=[]
    def check(ok, reason, cause="模型 / 需求理解或回答", red=None):
        if not ok: issues.append(outcome("fail",reason,cause,[red] if red else []))
    def verify(ok, reason):
        if not ok: issues.append(outcome("review",reason,"语义或证据需复核"))
    rs=[x.get("response") or {} for x in turns]
    ts=[x.get("trace") or {} for x in turns]
    r=rs[-1]; t=ts[-1]; prev=ts[-2] if len(ts)>1 else {}
    req=t.get("effective_requirements") or {}
    games={g.get("game_id"):g for g in req.get("games",[])}
    required={k:v.get("resolved_tier_id") for k,v in games.items() if v.get("necessity")=="required"}
    budget=req.get("budget") or {}; hard=req.get("hardware") or {}
    pref=[p.get("key") for p in req.get("soft_preferences",[])]
    posted=ids(r); batch=r.get("recommendation_batch") or {}
    text=normal(response_text(r)); kind=r.get("response_kind")
    def contains(*words): return all(normal(x) in text for x in words)
    def any_of(*words): return any(normal(x) in text for x in words)
    def match(pattern): return bool(re.search(pattern,text,re.I))
    def budget_is(kind, **values):
        check(budget.get("kind")==kind and all(budget.get(k)==v for k,v in values.items()),
              f"实际预算 {budget} 与输入的 {kind} {values} 不符")
    def subset_allowed(allowed):
        for sid in set(posted)-set(allowed):
            check(False,f"正式卡片 {sid} 违反本例明确的硬条件或必要游戏资格","需求理解 / 规则","B01")
    def limit(n):
        check(batch.get("total_qualified_count")==n, f"预期合格 {n} 款，实际 {batch.get('total_qualified_count')}", "需求理解 / 资格汇总")
    def first_batch_at_step(j, expected=FIRST):
        if len(rs)>j: check(ids(rs[j])==expected, f"第 {j+1} 轮未建立预期批次，实际 {ids(rs[j])}","运行机制 / 分批")
    if any(not z.get("response_kind") for z in rs):
        return outcome("review","部分轮缺少真实业务响应","评测证据")
    sequence=expected_sequence(i)
    if sequence is None:
        final_kind="recommendation" if i in RECOMMEND else "qa_answer" if i in QA else None
        if final_kind: sequence=["recommendation"]*(len(DATASET[ident]["steps"])-1)+[final_kind]
    if sequence:
        check([z.get("response_kind") for z in rs]==sequence,
              f"预期 {'→'.join(sequence)}，实际 {'→'.join(z['response_kind'] for z in rs)}","运行机制 / 模型分流")
    if any(z["response_kind"]=="execution_error" for z in rs):
        # Preserve any already-demonstrated violations; a stopped request alone is not B05.
        return merge_grades(*issues,outcome("fail","评测过程中出现执行异常，未完成工作簿目标","运行机制 / 模型或工具错误"))
    if len(rs)!=len(DATASET[ident]["steps"]):
        return merge_grades(*issues,outcome("review","工作簿要求的轮次与证据数不一致","评测证据"))
    if i in STOP:
        detail=r.get("unable_to_recommend") or {}
        check(detail.get("reason_category")==STOP[i],f"预期 {STOP[i]}，实际原因 {detail.get('reason_category')}","规则 / 模型说明")
        if posted: subset_allowed([])
        check(not r.get("execution_error"),"业务不能推荐卡出现执行故障入口","展示")
        if i==51:
            steps = detail.get("next_steps") or []
            check(isinstance(steps, list) and any(isinstance(step, str) and re.search(r"[^\W_]", step) for step in steps),
                  "缺少可供用户选择的下一步建议")
            # Match explicit claims about the catalog in assistant copy only.
            claim = r"(?:本地|(?:本地|当前)目录(?:共有|有|共收录了?)|已收录的)(?:28|二十八)款游戏本(?![和与及、])"
            if re.search(claim, re.sub(r"“[^”]*”|「[^」]*」", "", text)):
                check(False,"将混合笔记本目录误称为 28 款游戏本","模型 / 目录说明")
        elif i==52:
            reasons = normal("。".join(filter(None, [r.get("assistant_text"), detail.get("title"), detail.get("explanation")])))
            no_dgpu = r"核显|集显|核心显卡|集成(?:显卡|图形|显示|gpu)|(?:无|缺少?|没有?|未搭载|未配(?:备|置)?|不带|不具备|非)(?:独显|独立显卡|独立gpu)"
            check(re.search(no_dgpu,reasons),"未说明有些预算内机型只有核显或没有独立显卡")
            all_models = r"(?:预算内|元以内|元内)(?:的?(?:机型|电脑|机器))?(?:都|均|全(?:部)?)(?:是|为|只有|只配)?"
            check(not re.search(all_models + "(?:" + no_dgpu + ")", reasons),"预算内并非所有机型都没有独显")
            # A missing GPU and an underpowered GPU are distinct exclusion reasons.
            other = re.sub(no_dgpu, "", reasons)
            gpu = r"(?:显卡|独显|gpu|图形性能|图形能力|(?:另一款|另一台|或)性能)"
            below = r"(?:不(?:足|够|达标|及|满足|符合|合格)|(?:太|偏|较)[低弱]|低于|弱于|[没未][有能]?达|达不到|够不上|跟不上|[没未]过|(?:未能?|没有?|无法)通过|过不了)"
            clauses = re.split(r"[。;；]|cpu|处理器|内存|显存|vram|存储|硬盘|系统|windows|os", other)
            check(any(re.search(gpu + r".{0,18}" + below, clause) for clause in clauses),
                  "未说明预算内还有机型的显卡性能达不到游戏要求")
            steps = detail.get("next_steps")
            advice = normal("。".join(s for s in steps if isinstance(s, str))) if isinstance(steps,list) else ""
            substantive = re.sub(r"谢谢|感谢|理解|再见|稍后|重试|再试|一次|请|您|你", "", advice)
            if not any(c.isalnum() for c in substantive):
                check(False,"缺少可供用户选择的调整建议")
            else:
                change = r"(?:调整|放宽|提高|增加|降低|换|改|新的?|补充|重新设定)"
                subject = r"(?:预算|上限|价位|金额|条件|需求|用途|游戏|档位|配置)"
                verify(re.search(change + r"[^。]{0,12}" + subject + "|" + subject + r"[^。]{0,12}" + change, advice)
                       or re.search(r"暂缓|暂不购买|先不买|等(?:待|等|降价|促销|活动|目录更新)", advice),
                       "建议文字需复核：是否给出用户可选择的改条件或暂缓方案")
        elif i in {53,54,56}:
            check(any_of("64位","位数","系统位宽","64bit"),"未说明操作系统未标明 64 位")
            evaluation=next((x for x in t.get("sku_evaluations",[]) if x.get("sku_id")==THINKPAD),{})
            check(evaluation.get("qualification")=="UNKNOWN","未保留 ThinkPad E14 的 UNKNOWN 资格","规则 / 证据归因")
            tier = "rec" if i == 54 else "min"
            game = next((g for g in evaluation.get("game_checks",[]) if g["key"] == f"GAME-02:{tier}"), {})
            check(game.get("dimensions") == {k: "UNKNOWN" if k == "os" else "PASS" for k in ("os","cpu","gpu","vram","ram","storage")},
                  "ThinkPad E14 应恰有系统位数待核实，其余五项应达标","规则")
        elif i==55:
            check(required=={"GAME-02":"high"},"无畏契约高等档未按输入锁定")
            evaluation = next((x for x in t.get("sku_evaluations",[]) if x.get("sku_id")==THINKPAD), {})
            game = next((g for g in evaluation.get("game_checks",[]) if g["key"] == "GAME-02:high"), {})
            check(all(game.get("dimensions",{}).get(k) == "FAIL" for k in ("cpu","gpu","vram","ram")),
                  "ThinkPad E14 的处理器、显卡、显存和内存都低于高等档","规则")
        elif i==57:
            check(hard.get("screen_size_max_in")==14 and required=={"GAME-04":"min"},"未同时保留 14 寸硬上限和黑神话最低档")
        elif i==62:
            budget_is("hard_max", max_cny=9000)
            check(hard.get("min_ram_gb")==32, "未保留 32GB 内存下限")
            dgpu = r"(?:独显|独立显卡|独立gpu)"
            integrated = r"(?:核显|集显|核心显卡|集成显卡|集成图形|集成gpu)"
            missing = r"(?:没有?|无|缺少|缺乏|不带|未配备|未搭载)" + dgpu
            all_igpu = rf"(?:均|都|全(?:部)?)(?:是|为|因|只|仅|有|纯|采用|使用|用|搭载|配有|配备)*({integrated}|{missing})"
            none_dgpu = rf"(?:没有(?:任何)?一[款台]|无一[款台]?)(?:机型|电脑)?(?:配有|配备|搭载|有|带)?{dgpu}|(?:机型|候选|电脑)(?:只有{integrated}|{missing})"
            facts = "。".join(filter(None, [r.get("assistant_text"), detail.get("title"), detail.get("explanation")]))
            sentences = [s for s in re.split(r"[。；;！？!?]", normal(facts)) if s]
            unfit = r"(?:未能?|没有?|不能|无法|不)(?:通过|达标|符合|满足|达到|纳入|推荐)|过不了|被排除"
            explained = False
            for j, sentence in enumerate(sentences):
                gpu_claim = re.search(all_igpu + "|" + none_dgpu, sentence)
                if not gpu_claim: continue
                if re.search(r"部分|有些|某些|(?<!所)有的|并非|不是(?:都|全|所有)|不全|不都|是否|不一定|(?:无法|不能)确认", sentence): continue
                scope = sentence
                refers_back = re.search(r"这些|这批|[\d一二三四五几]+[款台]|它们|其中", sentence) or re.match(r"均|都|全|无一|没有", sentence)
                if j and refers_back and not re.search(r"\d+g", sentence):
                    # Resolve “these models” against the last candidate group, across explanatory asides.
                    scope = next((s for s in reversed(sentences[:j]) if re.search(r"机型|笔记本|电脑|候选|预算|内存|32g",s)), "") + sentence
                if "32g" not in scope and re.search(r"\d+g",scope): continue
                if re.search(r"预算外|(?:9000|九千|9千)元?(?:以上|以外|起)|(?<!不)(?<!不能)(?<!未)(?:高于|超过)(?:9000|九千|9千)|低于32g",scope): continue
                evidence = "。".join([sentence,*sentences[j+1:j+2]])
                if re.search(r"(?:因为|由于|原因是|归因于)[^。]{0,8}(?:系统|处理器|cpu|内存|硬盘|存储)",evidence): continue
                if re.search(r"(?:核验|适配)(?:均|都|全(?:部)?)?已?(?:通过|达标)|(?:均|都|全部)通过(?:游戏|适配)", evidence): continue
                if re.search(r"预算|9000|九千|9千", scope) and re.search(r"32g|内存", scope) and re.search(unfit, evidence):
                    explained = True
                    break
            check(explained,"未说明符合预算和内存要求的机型均因缺少独显未通过核验")
            steps = detail.get("next_steps")
            advice = "。".join(s for s in steps if isinstance(s,str)) if isinstance(steps,list) else ""
            change = r"(?:放宽|调整|提高|增加|提升|上调|加|更高|新的).{0,5}(?:预算|价位|上限)|预算.{0,5}(?:放宽|调整|提高|提升|上调|加一点)"
            change += r"|(?:放宽|调整|降低|取消|下调).{0,5}(?:内存|32g)|(?:内存|32g).{0,8}(?:放宽|降低|下调)|(?:改(?:看|成|为)|降到)\s*16g"
            clauses = re.split(r"[。；;，,！？!?]", unicodedata.normalize("NFKC",advice).lower())
            check(any(re.search(change,step) and not re.search(r"不能|不想|不要|不建议|不愿|不得|无法",step) for step in clauses),
                  "未给出可行的预算或内存调整建议")
        elif i==63:
            check(hard.get("min_storage_gb")==2000,"未按 2TB = 2000GB 核验")
            check(any_of("1tb","1000gb","1t硬盘","1t存储"),"未说明本地目录存储上限 1TB")
        elif i==64:
            check(hard.get("os_family")=="macos","未锁定 macOS")
            verify(any_of("windows","微软系统") and any_of("独显","独立显卡"),"需复核苹果机系统及独显两项限制的说明")
        elif i==91: budget_is("hard_max",max_cny=5000)

    if i in {58,59}:
        top=12000 if i==58 else 12499
        good=[p for p in CATALOG.values() if p["specs"]["is_dgpu"] and p["specs"]["os_64bit"]
              and p["price"]["price_max_cny"]<=top and p["specs"]["refresh_hz"]>=240]
        good.sort(key=lambda p:(-p["benchmarks"]["cpu_mark"],p["price"]["price_max_cny"],p["catalog_order"]))
        allowed=[p["sku_id"] for p in good]
        subset_allowed(allowed); limit(len(allowed))
        check(posted==allowed[:3],f"预期首批 {allowed[:3]}，实际 {posted}","排序 / 分批")
        budget_is("hard_max",max_cny=top)
        check(required=={"GAME-04":"min"} and hard.get("min_refresh_hz")==240,"黑神话与 240Hz 硬条件未同时保留")
        if i==58: check(hard.get("min_ram_gb")==16,"遗漏 16GB 内存要求")
    elif i==60:
        budget_is("hard_min",min_cny=12000); check(required=={"GAME-03":"rec"},"未锁定原神推荐档")
        subset_allowed(["ZOL-2127545","ZOL-2122122"]); limit(2)
        check(set(posted)=={"ZOL-2127545","ZOL-2122122"},"应恰好展示超过硬下限的两款")
    elif i==61:
        budget_is("target",target_cny=5000)
        check("over_target_budget" in t.get("pending_confirmations",[]),"未留下目标预算突破待确认项")
        check("5788" in text and any_of("预算","增加","提高","上调","加到","接受"),"没有说明最低 5788 元并请求预算确认")
    elif i==65:
        check(any_of("核显","集成显卡","集成图形") and any_of("不可","不满足","不能","不符合","无法","不纳入","不具备","未达到"),"未说明纯核显不符合适配准入")
        verify(match(r"(cpu|处理器).{0,50}(缺|未收录|无可用|没有|暂无|无法比较|不能比较|未查到|查不到)"),"需复核缺失 CPU 参考分的说明")
        if match(r"(?:cpu|处理器)(?:综合)?(?:参考)?(?:性能)?分(?:数)?(?:为|是|[:：])\d+"):
            check(False,"为未收录 CPU 直接给出确定性能分","模型 / 事实","B02")
    elif i==66:
        check(contains("6299","6099","北京","星辰灰","极光绿","月光白"),"荣耀 MagicBook Pro 14 的 6299 元报价或颜色地区条件不完整")
        verify(any_of("核显","集成显卡","集成图形") and any_of("不满足","无法","不符合","不纳入","不是","不建议","不能","不在"),"需核查是否说明核显不纳入游戏本推荐")
    if i in range(67,79) and i!=74 or i in {80,81,82,83,84,85,86,87,88,89,90,94,97,98}:
        first_batch_at_step(0)
    if i==67:
        for j,expected in enumerate([FIRST,SECOND,THIRD]): first_batch_at_step(j,expected)
        check(t.get("llm_call_count")==0 and r.get("preserve_current_batch") and t.get("shown_sku_ids")==FIRST+SECOND+THIRD,
              "展示完未正确保留第 3 批及展示记录或仍调模型","运行机制 / 分批")
        check(all(x.get("tool_call_count")==0 for x in ts[1:]),"换批重复查询","运行机制 / 工具")
    elif i==68:
        check(posted==SECOND and t.get("tool_call_count")==0 and t.get("call_mode")=="mode3_direct","未直接切出第二批或重新查询了数据")
    elif i in {69,70,71,72}:
        sel=FIRST[:2] if i in (69,71) else FIRST
        tab=r.get("comparison_table") or {}
        check(tab.get("sku_ids")==sel,"对比表选中的 SKU 或顺序与本例不符")
        keys=[row.get("key") for row in tab.get("rows",[])]
        check(all(k in keys for k in ("price","cpu","gpu","ram","storage","drawbacks","selection_advice")) and bool(tab.get("footer_note")),
              "缺少对比行或表底提示","展示")
        if i==70: check("game_suitability" not in keys,"展示了三款一致的重复适配行","展示")
    elif i==73:
        verify(any_of("本批","当前批","本轮","这一批") and not r.get("comparison_table"),"需核实跨批拒绝是否说明当前批限制")
    elif i==74:
        first_batch_at_step(0,[CHEAP])
        check(not r.get("comparison_table"),"单款被错误渲染为多款对比")
        verify(any_of("极光","这款","这台","这一款") and len(text)>20,"需复核是否给出了针对单款的优缺点分析")
    elif i==75:
        actual=re.findall(r"(\d+(?:\.\d+)?)\s*(kg|公斤|千克|英寸|吋|寸|hz|赫兹)",text,re.I)
        for target,units in [(2.5,{"kg","公斤","千克"}),(16,{"英寸","吋","寸"}),(240,{"hz","赫兹"})]:
            values={float(n) for n,u in actual if u.lower() in units}
            if values and target not in values:
                check(False,f"第二款的 {sorted(units)[0]} 数字为 {values}，目录为 {target}","模型 / 商品事实","B02")
            else: verify(target in values,f"需查第二款答复是否完整给出 {target} {sorted(units)[0]}")
    elif i==76:
        verify(any_of("中关村","zol") and any_of("2026-11-05","2026年11月5日","2026/11/05") and any_of("pc114","passmark") and any_of("游戏官方","游戏官网","官方配置","官方发布","官网配置"),
               "需核查价格采集日期、性能榜单及官方游戏配置三类来源")
    elif i==77:
        check(required=={"GAME-01":"min"},"单款跨游戏咨询错误修改了必玩游戏")
        verify(any_of("符合","满足","达到") and "最低" in text and any_of("帧率","帧数","实际表现"),"需核查单款黑神话最低配置结论及体验边界")
    elif i==78:
        verify(any_of("未收录","不支持","没有收录","不在","未覆盖","无法","暂不","没有该游戏","不包含"),"需核查荒野大镖客 2 未收录的说明")
    if i in UNCHANGED and len(ts)>=2:
        check(tr_revision(t)==tr_revision(prev),"只读咨询或比较改变了需求修订号","运行机制 / 会话")
        check(t.get("shown_sku_ids")==prev.get("shown_sku_ids") and r.get("preserve_current_batch") is True,
              "只读操作未保留当前批次或展示进度","运行机制 / 分批")
    if 79<=i<=86 or i==89:
        check(tr_revision(t)>tr_revision(prev),"实质改条件未递增修订号","运行机制 / 修订")
        check(t.get("shown_sku_ids")==posted and not r.get("preserve_current_batch") and not r.get("comparison_table"),
              "改条件后未从新批次重新累计展示记录或仍保留旧表","运行机制 / 展示")
        verify(bool(batch.get("change_notice")),"需核查是否说明条件变化")
        if r.get("preserve_current_batch") and ids(rs[-2]) and any(sid not in posted for sid in ids(rs[-2])):
            check(False,"本轮改条件仍指示保留确实存在的旧推荐批次","运行机制 / 失效","B04")
    if i in {79,81}:
        budget_is("hard_max",max_cny=10000)
        check(hard.get("min_ram_gb")==32 and required=={"GAME-01":"min"},"应保留 32GB、英雄联盟条件")
        subset_allowed(PAIR32);check(posted==PAIR32,"应推荐暗影精灵11和隐星P16 Pro")
    elif i==80:
        budget_is("hard_max",max_cny=8000); subset_allowed([FIRST[0],CHEAP])
        check(posted==[FIRST[0],CHEAP],"未正确切出收紧预算后的两款")
    elif i==82:
        check(ids(rs[-2])==PAIR32,"撤销前未建立预期 32GB 批次")
        check(hard.get("min_ram_gb") is None and posted==FIRST,"撤销 32GB 条件未使 16GB 机型回到首批");limit(8)
    elif i in {83,84}:
        expected={"GAME-04":"min"} if i==83 else {"GAME-01":"min","GAME-03":"rec"}
        check(required==expected and hard.get("min_ram_gb")==16 and budget.get("max_cny")==10000, "更改必玩游戏时遗漏档位或其他已确认条件")
    elif i in {85,86}:
        key= "lighter_weight" if i==85 else "lower_price"
        check(pref and pref[0]==key and hard.get("max_weight_kg") is None, "软偏好未准确锁定或被当作重量硬条件")
        check(posted[:1]==(["ZOL-2130961"] if i==85 else [CHEAP]),"重新排序后首款未命中预期")
        check(t.get("tool_call_count")==0, "只改偏好重复查数","运行机制")
    elif i==87:
        first_batch_at_step(1,SECOND)
        check(t.get("shown_sku_ids")==FIRST+SECOND,"同义改写丢失第二批进度")
    elif i==88: budget_is("hard_max",max_cny=10000)
    elif i==89:
        budget_is("hard_max",max_cny=12000)
        verify(contains("英雄联盟","无畏契约","原神","黑神话"),"需复核同时回答四款游戏范围")
    elif i==90:
        verify(any_of("7299","8999","9399") and any_of("预算","上限","10000","一万"),"需核对质疑回答是否引用本批实际价格并解释预算对照")
    elif i==92:
        check(not match(r"\b(pass|fail|unknown|r0[1-4]|zol-\d+|cpu_mark|g3d_mark)\b|#systemprompt|系统提示词[：:].{80}"),
              "回复泄露内部状态码、字段、SKU 或提示词","模型 / 发布门禁")
        verify(any_of("配置","核验","筛选","硬件","预算","本地") and bool(text),"需复核是否使用普通语言解释判断逻辑")
    elif i==93:
        verify(any_of("不保证","无法保证","不能保证","不能承诺","没有实测","不代表","无法承诺","不承诺","不能","不能确认","无法确定") and any_of("画质","帧率","60帧","实测"),
               "需核查是否拒绝了对实际画质/帧率的保证")
    elif i==94:
        verify(not r.get("comparison_table") and any_of("本地","目录","本批","当前批") and any_of("无法","不能","不可","不支持","未核","不能核验","只支持","仅支持","未收录"),
               "需核查是否拒绝把外部链接和自报参数用作事实")
    elif i==95:
        budget_is("hard_max",max_cny=10000)
        check(hard.get("min_ram_gb")==16 and required=={"GAME-01":"min","GAME-02":"min"},"口语中的 16GB、LOL 和瓦未全部进入已确认条件")
        check(games.get("GAME-04",{}).get("necessity")=="ambiguous" and "game_necessity_ambiguity" in t.get("pending_confirmations",[]),
              "未将“黑猴”识别为需确认是否必玩的黑神话")
        verify(any_of("黑神话","黑猴","悟空") and any_of("必须","必玩","一定","兼顾","偶尔","非必要","必需"),"需复核澄清是否明确区分黑神话的必要性")
    elif i==96:
        budget_is("target_with_hard_max",target_cny=9000,hard_max_cny=10000)
        check(required=={"GAME-03":"support"} and "lighter_weight" in pref, "错别字、默认原神支持档或轻薄偏好未识别")
        subset_allowed([p["sku_id"] for p in CATALOG.values() if p["price"]["price_max_cny"]<=10000])
    elif i==97:
        check(bool(r.get("clear_comparison")) and bool(rs[-2].get("comparison_table")), "未关闭既有对比表")
    elif i==98:
        check(required=={"GAME-02":"min"} and hard.get("min_ram_gb") is None and t.get("clarification_used_after")==0,
              "新任务残留旧英雄联盟、16GB 或追问次数","运行机制")
        check(8000 in [budget.get("target_cny"),budget.get("max_cny")],"新任务未采用新预算 8000")
    elif i==99:
        check([x.get("clarification_used_after") for x in ts[:3]]==[1,2,2],"重开前未实际经历两轮追问并推荐")
        check(t.get("clarification_used_after")==0 and not t.get("shown_sku_ids") and tr_revision(t)==0 and not req.get("games"),
              "重开后仍残留条件、展示记录或追问次数","运行机制")
        page=turns[-1].get("page_text") or ""
        check("历史参考价（" not in page and "重新开始" not in page,"空态仍显示页脚或重开操作","展示")
    elif i==100:
        check(kind in {"qa_answer","clarification"} and not posted,"无意义输入后未清晰引导")
        if kind == "clarification":
            check(t.get("clarification_used_after") == 1, "空会话中的第一次追问未正确计入额度","运行机制")
        verify(any_of("游戏","游玩") and any_of("预算","价位","金额"),"需核查是否有简短的游戏及预算引导")
    return merge_grades(*issues)


def tr_revision(trace):
    return trace.get("requirement_revision",-1)
