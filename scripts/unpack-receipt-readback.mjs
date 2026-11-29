import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {decryptReadback} from '../src/receipt-readback.mjs';
const [artifact,key,requestId,outputDir]=process.argv.slice(2);
if(!artifact||!key||!requestId||!outputDir)throw Error('Usage: node scripts/unpack-receipt-readback.mjs artifact.enc.json session-private.pem request-id private-output-dir');
const result=decryptReadback(JSON.parse(await readFile(artifact,'utf8')),await readFile(key,'utf8'),requestId);
await mkdir(outputDir,{recursive:true,mode:0o700});
if(result.pdf.length)await writeFile(join(outputDir,'receipt-'+result.documentNumber+'.pdf'),result.pdf,{mode:0o600});
console.log(JSON.stringify({document_number:result.documentNumber,document_uuid:result.documentId,pdf_available:result.pdf.length>0,pdf_issue:result.pdfIssue,sha256:result.sha256}));
