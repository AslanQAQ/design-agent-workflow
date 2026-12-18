"""Pure checks shared with finite background verification. No system actions."""
import time

BACKUP_TEXT = 'Axure 似乎没有正常关闭. 想要查看自动保存的备份列表吗？\n\n您可以稍后通过菜单项 文件>从备份中恢复文件 找到备份.'

def backup_decline(children):
    texts=[c.get('text','').replace('\r\n','\n').strip() for c in children if c.get('class')=='Static' and c.get('visible')]
    buttons=[c for c in children if c.get('class')=='Button' and c.get('visible')]
    if texts != [BACKUP_TEXT] or sorted(c.get('id') for c in buttons)!=[6,7]:
        return None
    choices=[c for c in buttons if c.get('id')==7 and c.get('text')=='否(&N)']
    return choices[0] if len(choices)==1 else None

def wait_desktop_release(probe, timeout=8, clock=time.monotonic, sleep=time.sleep):
    """Only ERROR_FILE_NOT_FOUND proves absence. Access denied never counts."""
    deadline=clock()+timeout
    while True:
        exists,error=probe()
        if not exists:return {'desktopReleased':error==2,'desktopLookupError':error}
        if clock()>=deadline:return {'desktopReleased':False,'desktopLookupError':0}
        sleep(.2)
