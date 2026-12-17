import http.client
import ssl
import sys
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass
    def handle_one_request(self):
        self.connection.settimeout(10)
        super().handle_one_request()
    def relay(self,method):
        path = "/api/kiosk/" + ("snapshot" if method == "GET" else "action")
        if self.path != path or self.headers.get("Transfer-Encoding"):
            return self.send_error(404)
        token=self.headers.get("Authorization","")
        if not token.startswith("Bearer astk_"):
            return self.send_error(401)
        body=None
        if method=="POST":
            try:
                n=int(self.headers.get("Content-Length","0"))
            except ValueError:
                n=0
            if not 0<n<=4096:
                return self.send_error(400)
            body=self.rfile.read(n)
            if len(body)!=n:
                return self.send_error(400)
        upstream=http.client.HTTPConnection(sys.argv[2],8788,timeout=4)
        try:
            upstream.request(method,path,body,{"Authorization":token,"Accept":"application/json","Content-Type":"application/json"})
            r=upstream.getresponse()
            data=r.read(32769)
            if len(data)>32768 or 300<=r.status<400:
                return self.send_error(502)
            self.send_response(r.status)
            self.send_header("Content-Type","application/json")
            self.send_header("Content-Length",str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            print(self.client_address[0],method,path,r.status,len(data),flush=True)
        except (OSError,http.client.HTTPException):
            self.send_error(502)
        finally:
            upstream.close()
    def do_GET(self):
        self.relay("GET")
    def do_POST(self):
        self.relay("POST")

ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.minimum_version=ssl.TLSVersion.TLSv1_2
ctx.load_cert_chain("ubuntu.pem","ubuntu-key.pem")
class Server(ThreadingHTTPServer):
    def process_request_thread(self,request,address):
        try:
            request.settimeout(8)
            secure=ctx.wrap_socket(request,server_side=True)
        except OSError:
            request.close()
            return
        super().process_request_thread(secure,address)

with Server((sys.argv[1],8767),Handler) as server:
    server.serve_forever()
