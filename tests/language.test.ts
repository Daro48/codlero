import {test} from "node:test"
import assert from "node:assert/strict"
import {currentVersion,documentKey,family,position,range,relative,renameTargets} from "../src/language-core.ts"

test("UTF-16 offsets, language families and project boundaries",()=>{
  assert.deepEqual(position({lineNumber:2,column:"😀".length+1}),{line:1,character:2})
  assert.deepEqual(range({start:{line:0,character:1},end:{line:2,character:3}}),
    {startLineNumber:1,startColumn:2,endLineNumber:3,endColumn:4})
  assert.deepEqual(["typescript","javascript","rust","python","shell"].map(family),
    ["typescript","typescript","rust","python",null])
  assert.equal(relative("C:\\Code","c:\\Code\\a b\\ä.ts"),"a b/ä.ts")
  for(const path of ["/ab/b","/a/../b","/a//b","/a/a:ads","/a/./b"])
    assert.equal(relative("/a",path),undefined)
})

test("ignore stale diagnostics after editing or reopening",()=>{
  assert.equal(currentVersion(3,3,7,7),true)
  assert.equal(currentVersion(3,4,7,null),false)
  assert.equal(currentVersion(1,1,8,1),false)
})

test("rename rejects the entire edit for missing, replaced, stale or disposed models",()=>{
  const uri="file:///C:/test/a.ts"
  const key=documentKey(uri)
  assert.equal(key,documentKey("file:///c%3A/test/a.ts"))
  const doc={version:2,wire:7}
  const docs=new Map([[key,doc]])
  const versions=new Map([[doc,2]])
  const change={textDocument:{uri,version:7},edits:[{newText:"ok"}]}
  assert.equal(renameTargets([change],docs,versions,()=>2)?.length,1)
  for(const bad of [{kind:"create"},{textDocument:{uri:uri+"x"},edits:[]},
    {...change,textDocument:{uri,version:2}}])
    assert.equal(renameTargets([change,bad],docs,versions,()=>2),undefined)
  for(const live of [3,undefined])assert.equal(renameTargets([change],docs,versions,()=>live),undefined)
  docs.set(key,{...doc})
  assert.equal(renameTargets([change],docs,versions,()=>2),undefined)
})
