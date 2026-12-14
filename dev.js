import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {createServer} from 'vite';
import {MongoMemoryServer} from 'mongodb-memory-server-core';

export async function startDevelopment({host='127.0.0.1',port=5173}={}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Use a valid development port.');
  let database;
  let api;
  let vite;
  async function close() {
    try {
      await vite?.close();
    } finally {
      try {
        if (api?.listening) await new Promise(resolve=>api.close(resolve));
      } finally {
        await database?.stop();
      }
    }
  }

  try {
    if (!process.env.MONGODB_URI) {
      console.log('Starting a disposable local MongoDB. The first run downloads the MongoDB binary.');
      database = await MongoMemoryServer.create({
        binary:{version:'7.0.14'},
        instance:{ip:'127.0.0.1'}
      });
      process.env.MONGODB_URI = database.getUri('queuepulse_dev');
      process.env.JWT_SECRET = randomBytes(32).toString('hex');
      process.env.ADMIN_PASSWORD = randomBytes(16).toString('hex');
    }

    process.env.HOST = '127.0.0.1';
    process.env.PORT = '0';
    ({server:api} = await import('./server.js'));
    if (!api.listening) await once(api,'listening');
    process.env.QUEUEPULSE_PROXY_TARGET = 'http://127.0.0.1:'+api.address().port;
    vite = await createServer({server:{host,port},clearScreen:false});
    await vite.listen();
    return {vite,close,demoPassword:database ? process.env.ADMIN_PASSWORD : undefined};
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const {values} = parseArgs({options:{host:{type:'string'},port:{type:'string'}}});
    const {vite,close,demoPassword} = await startDevelopment({host:values.host,port:Number(values.port ?? 5173)});
    vite.printUrls();
    if (demoPassword) console.log('Disposable development login: admin / '+demoPassword);
    await new Promise(resolve=>{
      for (const signal of ['SIGINT','SIGTERM']) process.once(signal,resolve);
    });
    await close();
  } catch (error) {
    console.error('QueuePulse could not start:',error.message);
    process.exitCode = 1;
  }
}
