// Données de démo. Admin : ADMIN_PHONE / ADMIN_PIN (défaut 0340000000 / 0000) · conducteurs 0331111111 / 1234, 0332222222 / 5678
const AP = process.env.ADMIN_PHONE || '0340000000', APIN = process.env.ADMIN_PIN || '0000';
const B=`http://localhost:${process.env.PORT || 3070}/api`;
const c=async(p,body,t)=>(await fetch(B+p,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+(t||'')},body:JSON.stringify(body)})).json();
await c('/setup',{name:'Admin',phone:AP,pin:APIN});
const T=(await c('/login',{phone:AP,pin:APIN})).token;
await c('/drivers',{name:'Rakoto Jean',phone:'0331111111',pin:'1234'},T);
await c('/drivers',{name:'Rabe Paul',phone:'0332222222',pin:'5678'},T);
await c('/vehicles',{type:'moto',name:'Moto 1',plate:'1234 TBA',model:'Haojue 125',driver_id:2,weekly_amount:70000,start_date:'2026-12-01',current_km:4850,last_oil_km:3000,oil_interval_km:2000},T);
await c('/vehicles',{type:'moto',name:'Moto 2',plate:'5678 TBB',model:'TVS Apache',driver_id:3,weekly_amount:70000,start_date:'2026-12-01',current_km:2100,last_oil_km:1500,oil_interval_km:2000},T);
await c('/vehicles',{type:'velo',name:'Vélo 1',weekly_amount:10000,start_date:'2026-12-01'},T);
for(const [d,a] of [['03',30000],['06',30000],['10',30000],['14',40000],['18',30000]]) await c('/vehicles/1/payments',{date:'2026-12-'+d,amount:a},T);
for(const [d,a] of [['04',40000],['08',40000],['12',40000],['16',40000],['20',60000]]) await c('/vehicles/2/payments',{date:'2026-12-'+d,amount:a},T);
await c('/vehicles/3/payments',{date:'2026-12-15',amount:20000},T);
await c('/incomes',{month:'2026-12',source:'Salaire',amount:900000},T);
await c('/incomes',{month:'2026-12',source:'Loyer maison',amount:250000},T);
const ex=[['01',35000,'Courses'],['02',12000,'Transport'],['03',8000,'Repas'],['05',60000,'Jirama'],['07',15000,'Repas'],['09',90000,'Fournitures école'],['11',22000,'Courses'],['13',5000,'Café'],['15',48000,'Essence'],['17',30000,'Courses'],['19',120000,'Réparation'],['20',18000,'Repas'],['21',25000,'Courses'],['22',42000,'Marché']];
for(const [d,a,n] of ex) await c('/expenses',{date:'2026-12-'+d,amount:a,note:n},T);
console.log('ok');
