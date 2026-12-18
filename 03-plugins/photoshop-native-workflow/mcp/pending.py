"""One finite COM operation at a time; a wait deadline never cancels the operation."""
import json
import os
import queue
import subprocess
import sys
import threading
import uuid


class PendingWorker:
    def __init__(self, script, wait_seconds=20, factory=None):
        self.script = str(script)
        self.wait_seconds = wait_seconds
        self.factory = factory or subprocess.Popen
        self.process = None
        self.replies = None
        self.current = None
        self.results = {}
        self.transport_fault = False
        self.reader = None

    def _start(self):
        if self.process is not None and self.process.poll() is None:
            return
        self.process = self.factory([sys.executable, '-u', self.script],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, encoding='utf-8', creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
            env=os.environ | {'PYTHONIOENCODING': 'utf-8'})
        self.replies = queue.Queue()
        proc, replies = self.process, self.replies
        def read():
            try:
                for line in proc.stdout:
                    replies.put(line)
            finally:
                replies.put(None)
                proc.stdout.close()
        self.reader=threading.Thread(target=read, daemon=True)
        self.reader.start()

    def submit(self, payload):
        if self.transport_fault:
            raise RuntimeError('Worker reply was unconfirmed; diagnose and reconnect explicitly. No command started.')
        if self.current and self.current['status'] == 'running':
            raise RuntimeError('Previous operation unresolved; call operation_status with ' + self.current['operation_id'] + '. No new command started.')
        self._start()
        request = json.loads(payload)
        operation = {'operation_id': uuid.uuid4().hex, 'operation': request['name'], 'status': 'running'}
        request['request_id'] = operation['operation_id']
        self.current = operation
        try:
            self.process.stdin.write(json.dumps(request, ensure_ascii=False) + '\n')
            self.process.stdin.flush()
        except (OSError, ValueError):
            self.transport_fault = True
            return self._finish({'ok': False, 'error': 'Worker input failed; operation outcome unknown', 'outcome': 'unknown'})
        return self.poll(operation['operation_id'], self.wait_seconds)

    def _finish(self, result):
        status = 'completed' if result.get('ok') is True else 'failed'
        answer = dict(self.current, status=status, result=result,
                      ok=result.get('ok') is True, retryAllowed=False)
        self.current = answer
        self.results[answer['operation_id']] = answer
        while len(self.results) > 16:
            self.results.pop(next(iter(self.results)))
        return answer

    def poll(self, operation_id, wait_seconds=0):
        if operation_id in self.results:
            return self.results[operation_id]
        if not self.current or operation_id != self.current['operation_id']:
            raise ValueError('Unknown operation_id for this connection')
        try:
            line = self.replies.get(timeout=wait_seconds)
        except queue.Empty:
            return dict(self.current, ok=False, outcome='pending', retryAllowed=False,
                        nextStep='Query operation_status; do not repeat the original command')
        if line is None:
            self.transport_fault = True
            return self._finish({'ok': False, 'error': 'COM worker exited; inspect documents and output before reconnecting', 'outcome': 'unknown'})
        try:
            envelope = json.loads(line)
            if envelope.get('request_id') != operation_id or not isinstance(envelope.get('result'), dict):
                raise ValueError('Mismatched worker reply')
            return self._finish(envelope['result'])
        except (ValueError, TypeError):
            self.transport_fault = True
            return self._finish({'ok': False, 'error': 'Unconfirmed worker reply; inspect before continuing', 'outcome': 'unknown'})

    def close(self):
        # Only the connection worker is stopped when the client itself closes.
        # Photoshop and its documents are never closed or killed here.
        if self.process is not None:
            if not self.process.stdin.closed:self.process.stdin.close()
            if self.process.poll() is None:
                try:
                    self.process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    self.process.terminate()
                    self.process.wait(timeout=3)
            if self.reader:self.reader.join(timeout=1)

