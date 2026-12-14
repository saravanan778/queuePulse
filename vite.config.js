export default {
  server:{
    proxy:{
      '/api':{
        target:process.env.QUEUEPULSE_PROXY_TARGET || 'http://127.0.0.1:'+(process.env.PORT || 3000),
        configure(proxy) {
          proxy.on('error',(_error,_request,response)=>{
            if (!response.headersSent && !response.writableEnded) {
              response.writeHead(503,{'Content-Type':'application/json'});
              response.end(JSON.stringify({error:'QueuePulse API is unavailable. Check the development server terminal.'}));
            }
          });
        }
      }
    }
  }
};
