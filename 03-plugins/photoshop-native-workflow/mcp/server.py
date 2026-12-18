"""Local MCP stdio adapter. Workers isolate COM hangs, not security permissions."""
import json
import math
from pathlib import Path
import sys
import uuid
from pending import PendingWorker
from dialogs import diagnose

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = (ROOT / "WORKFLOW.txt").read_text(encoding="utf-8")
SESSION = uuid.uuid4().hex
READ = False
STARTED = False
SETTLED = set()
MANAGER = PendingWorker(ROOT / 'mcp' / 'worker.py')


def worker_call(payload):
    return MANAGER.submit(payload)


def schema(properties=None, required=None):
    return {"type": "object", "properties": properties or {}, "required": required or [], "additionalProperties": False}


S = {"type": "string"}
B = {"type": "boolean", "default": False}
DOC = {"type": "string", "description": "完整本地文档路径，或本连接创建的新文档 token"}
TOOLS = [
    ("get_workflow", "读取 Photoshop 原生交付流程；其他工具前必读。", schema(), True),
    ("health_check", "只读核对本机注册与已有 Photoshop 实例，不启动应用。", schema(), True),
    ("start_connection", "连接已有 Photoshop。只有 allow_launch=true 才允许启动应用。", schema({"allow_launch":B}), False),
    ("create_document", "创建指定像素尺寸的透明 RGB 文档，返回当前连接专用 token。", schema({"width_px":{"type":"integer","minimum":1,"maximum":10000},"height_px":{"type":"integer","minimum":1,"maximum":10000},"resolution":{"type":"number","default":72},"name":S},["width_px","height_px"]), False),
    ("open_document", "打开明确指定的本地文档；已打开则复用。", schema({"path":S},["path"]), False),
    ("inspect_document", "只读检查指定已打开文档的尺寸、文字与图层。", schema({"document":DOC},["document"]), True),
    ("run_script", "在明确的 doc 上执行授权 ES3 ExtendScript，输入 data，结果赋给 result。具有当前用户权限，并非安全沙箱。默认不保存。", schema({"document":DOC,"code":S,"data":{"type":"object"}},["document","code"]), False),
    ("save_document", "将指定文档另存分层 PSD；已有输出一律拒绝覆盖。", schema({"document":DOC,"output_path":S},["document","output_path"]), False),
    ("export_preview", "在独立临时副本中导出并解码验证原尺寸 PNG/JPG，保护源稿；JPG须明确底色，16位转JPG须明确允许降位深。", schema({"document":DOC,"output_path":S,
        "color_policy":{"type":"string","enum":["preserve","srgb"],"default":"preserve","description":"preserve保留颜色与模式；srgb仅用于本单已确定的屏幕看稿"},
        "jpeg_background":{"type":"string","description":"JPG必填底色，#RRGGBB，例如#FFFFFF；透明输出用PNG"},
        "jpeg_quality":{"type":"integer","minimum":0,"maximum":12,"default":10},
        "allow_8bit_conversion":{"type":"boolean","default":False,"description":"仅JPEG：明确允许临时副本从16位转8位；不影响原稿"}},["document","output_path"]), False),
    ("close_document", "关闭明确指定且已保存的文档；拒绝丢弃修改。", schema({"document":DOC},["document"]), False),
    ("operation_status", "继续查询同一操作，不重发命令、不结束工作进程；完成结果保留。", schema({"operation_id":S,"wait_seconds":{"type":"number","minimum":0,"maximum":20}},["operation_id"]), True),
    ("diagnose", "仅读取Photoshop弹窗和分类，独立于COM，可在操作等待期间使用；不点击、不切换窗口。", schema(), True),
    ("list_documents", "只读列出已有文档的身份及短时恢复标识，不读取正文，不切换文档。", schema(), True),
    ("recover_document", "按list_documents返回的恢复标识重新绑定文档；核对同一应用实例及文档身份，不修改作品。", schema({"recovery_id":S},["recovery_id"]), True),
]

# Compact discovery avoids advertising ten copies of the workflow. The ten legacy
# call names remain accepted for existing clients; all capabilities are exposed here.
PUBLIC_TOOLS = [
    TOOLS[0],
    ("connection", "连接能力：health_check 只读检查；start_connection 默认只连接已有程序。先 get_workflow。", schema({
        "action":{"type":"string","enum":["health_check","start_connection","operation_status","diagnose","list_documents"]},
        "allow_launch":B,"operation_id":S,"wait_seconds":{"type":"number","minimum":0,"maximum":20}}, ["action"]), False),
    ("document", "指定文档的原生能力及恢复绑定。parameters 按 get_workflow 的参数说明填写；保留旧版，拒绝覆盖或丢弃修改。", schema({
        "action":{"type":"string","enum":["create_document","open_document","inspect_document","run_script","save_document","export_preview","close_document","recover_document"]},
        "parameters":{"type":"object"}}, ["action","parameters"]), False),
]

def validate(spec, args):
    if not isinstance(args, dict) or set(args)-set(spec[2]["properties"]):
        raise ValueError("Unexpected arguments")
    if any(k not in args for k in spec[2]["required"]):
        raise ValueError("Missing required arguments")
    for key,value in args.items():
        rule=spec[2]["properties"][key]
        expected=rule.get('type')
        types={'string':str,'boolean':bool,'object':dict,'integer':int,'number':(int,float)}
        if expected in types and (not isinstance(value,types[expected]) or expected in ('integer','number') and isinstance(value,bool)):
            raise ValueError('Invalid argument type: '+key)
        if expected in ('integer','number') and not math.isfinite(value):
            raise ValueError('Non-finite number: '+key)
        if 'enum' in rule and value not in rule['enum']:raise ValueError('Unknown action')
        if 'minimum' in rule and value < rule['minimum']:raise ValueError('Argument below limit: '+key)
        if 'maximum' in rule and value > rule['maximum']:raise ValueError('Argument exceeds limit: '+key)


def call(name, args):
    global READ, STARTED
    if name in ('connection','document'):
        validate(next(t for t in PUBLIC_TOOLS if t[0]==name),args)
        if name=='connection':
            if args['action']=='health_check' and 'allow_launch' in args:raise ValueError('health_check never launches')
            return call(args['action'],{k:v for k,v in args.items() if k!='action'})
        return call(args['action'],args['parameters'])
    spec = next((t for t in TOOLS if t[0] == name), None)
    if spec is None:
        raise ValueError("Unknown tool")
    validate(spec,args)
    if name == "get_workflow":
        READ = True
        return {"workflow": WORKFLOW,"version":"1.3.2","operations":[{"name":n,"description":d,"parameters":s} for n,d,s,_ in TOOLS[1:]]}
    if name == "run_script" and "--allow-scripts" not in sys.argv[1:]:
        raise ValueError("Script execution disabled. Review the code before opting in with --allow-scripts.")
    if not READ:
        raise ValueError("Call get_workflow first")
    if name == 'diagnose':
        result=diagnose('photoshop')
        result['operation']={k:v for k,v in (MANAGER.current or {}).items() if k in ('operation_id','operation','status')}
        return result
    if name == 'operation_status':
        return settle(MANAGER.poll(args['operation_id'], args.get('wait_seconds',0)))
    if name != "health_check" and name != "start_connection" and not STARTED:
        raise ValueError("Call start_connection for the authorized work first")
    payload = json.dumps({"name": name, "args": args, "session": SESSION}, ensure_ascii=False)
    try:
        state = worker_call(payload)
    except Exception:
        if not MANAGER.current or MANAGER.current['status']!='running':
            STARTED = False
        raise
    return settle(state)


def settle(state):
    global STARTED
    if state['status']=='running':
        return state
    result=state['result']
    if state['operation_id'] not in SETTLED:
        if not result.get('ok'):
            STARTED = False
        elif state['operation']=='start_connection':
            STARTED = True
        SETTLED.add(state['operation_id'])
    return {**result, 'status':state['status'], 'operation_id':state['operation_id'],
            'operation':state['operation'], 'retryAllowed':False}


def dispatch(req):
    method = req.get("method")
    if method == "initialize":
        offered = req.get("params", {}).get("protocolVersion", "2024-11-05")
        supported = {"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"}
        return {"protocolVersion": offered if offered in supported else "2025-11-25", "capabilities": {"tools": {}}, "serverInfo": {"name": "photoshop-native-workflow", "version": "1.3.2"}, "instructions": WORKFLOW}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [{"name": n, "description": d, "inputSchema": s, "annotations": {"readOnlyHint": read, "destructiveHint": not read, "openWorldHint": n == "document"}} for n, d, s, read in PUBLIC_TOOLS]}
    if method == "tools/call":
        try:
            p = req.get("params", {})
            result = call(p.get("name"), p.get("arguments", {}))
            return {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}], "isError": result.get('ok') is False and result.get('status') != 'running'}
        except Exception as exc:
            return {"content": [{"type": "text", "text": str(exc)}], "isError": True}
    raise ValueError("Method not found")


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        req = {}
        try:
            req = json.loads(line)
            if "id" not in req:
                continue
            response = {"jsonrpc": "2.0", "id": req["id"], "result": dispatch(req)}
        except Exception as exc:
            response = {"jsonrpc": "2.0", "id": req.get("id"), "error": {"code": -32603, "message": str(exc)}}
        print(json.dumps(response, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    finally:
        MANAGER.close()
