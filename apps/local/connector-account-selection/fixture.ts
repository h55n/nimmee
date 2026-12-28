import {mkdtempSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openConnectorAccountMetadata,type DirectoryScope,type BrokerReply} from '../connector-accounts/index.ts';
import {account,accounts,scope,snapshot,harness} from '../connector-accounts/test/fixture.ts';
import {bindConnectorAccountSelection} from './index.ts';
export {account,accounts,scope,snapshot};
export function createSelectionFixture(){
  const path=join(realpathSync(mkdtempSync(join(tmpdir(),'nimmee-account-selection-'))),'accounts.sqlite');
  const broker=harness();let store=openConnectorAccountMetadata(path,'create-new',broker.deps),port=bindConnectorAccountSelection(store,scope),closed=false;
  let reads=0,refreshes=0,choices=0;
  return {
    read(){reads++;return port.read();},refresh(value:unknown){refreshes++;return port.refresh(value);},select(value:unknown){choices++;return port.select(value);},
    setReply(value:BrokerReply){broker.reply=value;},get broker(){return broker;},
    reopen(){if(closed)throw new Error('Fixture closed');store.close();store=openConnectorAccountMetadata(path,'open-existing',broker.deps);port=bindConnectorAccountSelection(store,scope);},
    borrow(subject:DirectoryScope){return bindConnectorAccountSelection(store,subject);},
    competing(){const other=openConnectorAccountMetadata(path,'open-existing',broker.deps);return {port:bindConnectorAccountSelection(other,scope),close:()=>other.close()};},
    counts(){const db=new DatabaseSync(path,{readOnly:true});try{return {directories:Number(db.prepare('SELECT count(*) n FROM connector_directory').get()?.n),receipts:Number(db.prepare('SELECT count(*) n FROM connector_preference_receipt').get()?.n),reads,refreshes,choices};}finally{db.close();}},
    close(){if(!closed){store.close();closed=true;}},
  };
}
