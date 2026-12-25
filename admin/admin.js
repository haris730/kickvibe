const $ = id => document.getElementById(id);
const api = async (path, options={}) => {
 const response = await fetch(path,{credentials:"same-origin",headers:{"content-type":"application/json",...(options.headers||{})},...options});
 const data = await response.json().catch(()=>({}));
 if(!response.ok) throw new Error((data.error || "Request failed") + (data.diagnostic ? " (" + data.diagnostic + ")" : ""));
 return data;
};
async function derivePasswordHash(password, salt) {
 const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
 const bits = await crypto.subtle.deriveBits({name:"PBKDF2",salt:decodeB64url(salt),iterations:310000,hash:"SHA-256"},key,256);
 return encodeB64url(new Uint8Array(bits));
}
function encodeB64url(bytes){let s="";for(const b of bytes)s+=String.fromCharCode(b);return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");}
function decodeB64url(value){const b=value.replace(/-/g,"+").replace(/_/g,"/");return Uint8Array.from(atob(b+"=".repeat((4-b.length%4)%4)),c=>c.charCodeAt(0));}
function message(text, bad=false){$("authMessage").textContent=text;$("authMessage").className=bad?"notice error":"notice";}
function showAuth(setup=false){$("authView").hidden=false;$("appView").hidden=true;$("loginForm").hidden=setup;$("setupForm").hidden=!setup;$("authTitle").textContent=setup?"Create Admin Account":"Admin Login";$("authHint").textContent=setup?"First-time setup. This can only be done once.":"Sign in to manage your products and inventory.";}
function showApp(){ $("authView").hidden=true;$("appView").hidden=false;loadProducts(); }
async function check(){try{await api("/api/admin/session");showApp();}catch{try{const s=await api("/api/admin/setup-status");showAuth(s.setupRequired);}catch{showAuth(false);message("Admin service abhi configure nahi hua.",true);}}}
$("loginForm").addEventListener("submit",async e=>{e.preventDefault();try{const email=$("loginEmail").value.trim().toLowerCase();const saltData=await api("/api/admin/login-salt?email="+encodeURIComponent(email));const passwordHash=await derivePasswordHash($("loginPassword").value,saltData.salt);await api("/api/admin/login",{method:"POST",body:JSON.stringify({email,passwordHash})});showApp();}catch(err){message(err.message,true);}});
$("setupForm").addEventListener("submit",async e=>{e.preventDefault();try{const saltBytes=crypto.getRandomValues(new Uint8Array(16));const salt=encodeB64url(saltBytes);const passwordHash=await derivePasswordHash($("setupPassword").value,salt);await api("/api/admin/setup",{method:"POST",body:JSON.stringify({email:$("setupEmail").value,setupToken:$("setupToken").value,salt,passwordHash})});showApp();}catch(err){message(err.message,true);}});
$("logoutBtn").onclick=async()=>{try{await api("/api/admin/logout",{method:"POST",body:"{}"});}finally{showAuth(false);}};
let products=[];
async function loadProducts(){try{products=await api("/api/admin/products");render();}catch(e){$("productList").textContent=e.message;}}
function render(){const q=$("searchProducts").value.toLowerCase();const list=products.filter(p=>p.name.toLowerCase().includes(q));$("productList").innerHTML=list.length?list.map(p=>`<article class="product-row"><div class="thumb">${p.images[0]?'<img src="'+escapeHtml(p.images[0])+'" alt="">':'<span>KV</span>'}</div><div class="product-info"><strong>${escapeHtml(p.name)}</strong><small>${escapeHtml(p.category)} · Rs. ${Number(p.price).toLocaleString("en-PK")} · Stock: ${p.stock}</small></div><span class="status ${p.published?'live':'draft'}">${p.published?'Published':'Draft'}</span><button class="ghost edit" data-id="${escapeHtml(p.id)}">Edit</button><button class="danger delete" data-id="${escapeHtml(p.id)}">Delete</button></article>`).join(""):'<div class="empty">No products found. Add your first product.</div>';}
function escapeHtml(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
$("searchProducts").oninput=render;
function edit(p={}){$("editor").hidden=false;$("editorTitle").textContent=p.id?"Edit Product":"Add Product";$("productId").value=p.id||"";$("name").value=p.name||"";$("price").value=p.price??"";$("oldPrice").value=p.oldPrice??"";$("category").value=p.category||"Sneakers";$("gender").value=p.gender||"Unisex";$("sizes").value=(p.sizes||[]).join(", ");$("stock").value=p.stock??1;$("badge").value=p.badge||"";$("images").value=(p.images||[]).join("\n");$("desc").value=p.desc||"";$("published").checked=!!p.published;$("editor").scrollIntoView({behavior:"smooth"});}
$("uploadImagesBtn").onclick=async()=>{
 const files=Array.from($("imageFiles").files||[]);
 if(!files.length){$("uploadStatus").textContent="Pehle image select karein.";return;}
 const existing=$("images").value.split("\n").map(x=>x.trim()).filter(Boolean);
 if(existing.length+files.length>9){$("uploadStatus").textContent="Ek product mein maximum 9 images ho sakti hain.";return;}
 $("uploadImagesBtn").disabled=true;
 let added=0;
 try{
  for(const file of files){
   $("uploadStatus").textContent="Uploading "+(added+1)+"/"+files.length+"...";
   const form=new FormData();form.append("file",file);
   const response=await fetch("/api/admin/upload",{method:"POST",credentials:"same-origin",body:form});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error((data.error||"Image upload failed.")+(data.diagnostic?" ("+data.diagnostic+")":""));
   existing.push(data.url);added++;
   $("images").value=existing.join("\n");
  }
  $("uploadStatus").textContent=added+" image(s) upload ho gayi. Ab Save Product dabayein.";
  $("imageFiles").value="";
 }catch(err){
  $("uploadStatus").textContent=added+" image(s) upload hui; baqi upload nahi hui. "+err.message;
 }finally{$("uploadImagesBtn").disabled=false;}
};
$("newProductBtn").onclick=()=>edit();$("closeEditor").onclick=$("cancelEdit").onclick=()=>{$("editor").hidden=true;};
$("productList").addEventListener("click",async e=>{const id=e.target.dataset.id;if(!id)return;const p=products.find(x=>x.id===id);if(e.target.classList.contains("edit"))edit(p);if(e.target.classList.contains("delete")&&confirm("Is product ko permanently delete karna hai?")){try{await api("/api/admin/products/"+encodeURIComponent(id),{method:"DELETE",body:"{}"});await loadProducts();}catch(err){alert(err.message);}}});
$("productForm").addEventListener("submit",async e=>{e.preventDefault();const id=$("productId").value;const p={id:id||undefined,name:$("name").value.trim(),price:Number($("price").value),oldPrice:$("oldPrice").value?Number($("oldPrice").value):null,category:$("category").value,gender:$("gender").value,sizes:$("sizes").value.split(",").map(x=>x.trim()).filter(Boolean),stock:Number($("stock").value)||0,badge:$("badge").value.trim(),images:$("images").value.split("\n").map(x=>x.trim()).filter(Boolean),desc:$("desc").value.trim(),published:$("published").checked};try{await api(id?"/api/admin/products/"+encodeURIComponent(id):"/api/admin/products",{method:id?"PUT":"POST",body:JSON.stringify(p)});$("editor").hidden=true;await loadProducts();alert("Product save ho gaya.");}catch(err){alert(err.message);}});
check();

// Show selected product images beside the file picker before uploading.
let previewObjectUrls=[];
$("imageFiles").addEventListener("change",()=>{
 const preview=$("imagePreview");
 previewObjectUrls.forEach(url=>URL.revokeObjectURL(url));
 previewObjectUrls=[];
 preview.innerHTML="";
 const files=Array.from($("imageFiles").files||[]);
 if(!files.length){preview.innerHTML="<span>Image preview yahan nazar aayega</span>";return;}
 files.forEach((file,index)=>{
  const url=URL.createObjectURL(file);previewObjectUrls.push(url);
  const img=document.createElement("img");
  img.src=url;img.alt="Selected product image "+(index+1);
  if(files.length>1)img.className="preview-tile";
  preview.appendChild(img);
 });
});
