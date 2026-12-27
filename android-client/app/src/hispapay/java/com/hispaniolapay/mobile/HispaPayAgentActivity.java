package com.hispaniolapay.mobile;

import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.*;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import com.google.android.gms.auth.api.signin.*;
import com.google.firebase.messaging.FirebaseMessaging;
import org.json.*;
import java.util.concurrent.*;
import java.util.Locale;

public final class HispaPayAgentActivity extends Activity {
    private static final int NAVY=0xff102340, GREEN=0xff087b49, BG=0xfff3f6fa, INK=0xff12223a;
    private final ExecutorService executor=Executors.newSingleThreadExecutor();
    private final Handler handler=new Handler(Looper.getMainLooper());
    private ApiClient api;
    private GoogleSignInClient google;
    private LinearLayout root, content;
    private JSONObject data=new JSONObject();
    private String tab="Inicio";
    private boolean loading, signedIn;
    private final Runnable poll=new Runnable(){ public void run(){ if(signedIn) refresh(false); handler.postDelayed(this,15000); }};
    @Override public void onCreate(Bundle state){ super.onCreate(state); getWindow().setStatusBarColor(NAVY); api=new ApiClient(this);
        google=GoogleSignIn.getClient(this,new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN).requestIdToken(getString(R.string.default_web_client_id)).requestEmail().build());
        if(Build.VERSION.SDK_INT>=33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=android.content.pm.PackageManager.PERMISSION_GRANTED) requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},45);
        if(api.hasSession()) refresh(true); else login(); handler.postDelayed(poll,15000);
    }
    @Override protected void onDestroy(){ handler.removeCallbacks(poll); executor.shutdownNow(); super.onDestroy(); }
    @Override protected void onNewIntent(Intent intent){ super.onNewIntent(intent); if(signedIn){tab="Solicitudes"; refresh(true);} }
    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private LinearLayout column(){LinearLayout l=new LinearLayout(this);l.setOrientation(LinearLayout.VERTICAL);return l;}
    private TextView text(String s,int size,int color,boolean bold){TextView t=new TextView(this);t.setText(s);t.setTextSize(size);t.setTextColor(color);if(bold)t.setTypeface(Typeface.DEFAULT,Typeface.BOLD);return t;}
    private GradientDrawable rounded(int color){GradientDrawable d=new GradientDrawable();d.setColor(color);d.setCornerRadius(dp(16));return d;}
    private void add(LinearLayout p,View v,int height){LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(-1,height<0?height:dp(height));lp.bottomMargin=dp(10);p.addView(v,lp);}
    private Button button(String s,Runnable r){Button b=new Button(this);b.setText(s);b.setAllCaps(false);b.setTextColor(Color.WHITE);b.setBackground(rounded(GREEN));b.setOnClickListener(v->r.run());return b;}
    private EditText field(String hint,int type){EditText e=new EditText(this);e.setHint(hint);e.setInputType(type);e.setTextColor(INK);e.setSingleLine(true);return e;}
    private void base(String title){root=column();root.setBackgroundColor(BG);TextView head=text(title,24,Color.WHITE,true);head.setPadding(dp(20),dp(16),dp(20),dp(16));head.setBackgroundColor(NAVY);root.addView(head);ScrollView scroll=new ScrollView(this);content=column();content.setPadding(dp(16),dp(18),dp(16),dp(18));scroll.addView(content);root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));setContentView(root);}
    private void error(String msg){new AlertDialog.Builder(this).setTitle("HispaPay").setMessage(msg).setPositiveButton("Entendido",null).show();}
    private void login(){signedIn=false;base("HispaPay · Agentes");add(content,text("Acceso exclusivo para agentes autorizados",20,INK,true),-2);EditText email=field("Correo electrónico",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS),password=field("Contraseña",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);add(content,email,54);add(content,password,54);add(content,button("Iniciar sesión",()->authenticate(()->api.login(email.getText().toString(),password.getText().toString()))),52);add(content,button("Continuar con Google",()->startActivityForResult(google.getSignInIntent(),42)),52);}
    interface Operation{JSONObject run()throws Exception;}
    private void authenticate(Operation op){if(loading)return;loading=true;executor.execute(()->{try{op.run();JSONObject response=api.hispaPayOrders();runOnUiThread(()->{loading=false;authorized(response);});}catch(Exception e){api.logout();runOnUiThread(()->{loading=false;login();error(e.getMessage());});}});}
    @Override protected void onActivityResult(int request,int result,Intent intent){super.onActivityResult(request,result,intent);if(request!=42)return;try{String token=GoogleSignIn.getSignedInAccountFromIntent(intent).getResult(com.google.android.gms.common.api.ApiException.class).getIdToken();if(token==null)throw new Exception("Google no devolvió una credencial");authenticate(()->api.loginWithGoogle(token));}catch(Exception e){error("No se completó el acceso con Google: "+e.getMessage());}}
    private void authorized(JSONObject response){data=response;signedIn=true;render();FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token->executor.execute(()->{try{api.registerDeviceToken(token);}catch(Exception ignored){}}));}
    private void refresh(boolean visible){if(loading)return;loading=true;if(visible&&!signedIn){base("HispaPay");add(content,text("Verificando acceso…",18,INK,true),-2);}executor.execute(()->{try{JSONObject response=api.hispaPayOrders();runOnUiThread(()->{loading=false;if(!signedIn)authorized(response);else{data=response;render();}});}catch(Exception e){runOnUiThread(()->{loading=false;if(!signedIn){api.logout();login();}if(visible)error(e.getMessage());});}});}
    private String money(double n){return String.format(Locale.US,"%,.2f",n);}
    private LinearLayout card(String title){LinearLayout c=column();c.setPadding(dp(16),dp(14),dp(16),dp(14));c.setBackground(rounded(Color.WHITE));add(content,c,-2);add(c,text(title,18,INK,true),-2);return c;}
    private void render(){base("HispaPay · "+tab);JSONArray orders=data.optJSONArray("orders");if(orders==null)orders=new JSONArray();double total=0,benefit=0;int pending=0,done=0;for(int i=0;i<orders.length();i++){JSONObject o=orders.optJSONObject(i);if(o==null)continue;if("completed".equals(o.optString("status"))){done++;total+=o.optDouble("amountDOP",0);benefit+=o.optDouble("agentBenefitDOP",0);}else pending++;}
        JSONObject agent=data.optJSONObject("agent");if(tab.equals("Inicio")){LinearLayout c=card(agent==null?"Agente":agent.optString("name","Agente"));add(c,text("Pendientes: "+pending+"   Completadas: "+done,18,INK,true),-2);add(c,text("Beneficio acumulado RD$"+money(benefit),24,GREEN,true),-2);add(c,button("Cerrar sesión",()->{api.logout();google.signOut();login();}),48);}
        else if(tab.equals("Contabilidad")||tab.equals("Beneficios")){LinearLayout c=card(tab);add(c,text("Total procesado RD$"+money(total),22,INK,true),-2);add(c,text("Completadas: "+done,16,INK,false),-2);add(c,text("Beneficio RD$"+money(benefit),24,GREEN,true),-2);add(c,text("Comisión asignada: "+(agent==null?0:agent.optDouble("benefitPercent",0))+"%",16,INK,false),-2);JSONArray settlements=data.optJSONArray("settlements");if(settlements!=null)for(int i=0;i<settlements.length();i++){JSONObject p=settlements.optJSONObject(i);if(p!=null)add(c,text("Liquidación · RD$"+money(p.optDouble("amountDOP",0))+" · "+p.optString("week"),15,INK,false),-2);}}
        else {for(int i=0;i<orders.length();i++){JSONObject o=orders.optJSONObject(i);if(o==null)continue;String status=o.optString("status");if(tab.equals("Historial")?!status.equals("completed"):status.equals("completed"))continue;LinearLayout c=card(o.optString("operator")+" · "+money(o.optDouble("amountHTG",0))+" HTG");add(c,text(o.optString("recipientName")+" · +"+o.optString("recipientPhone"),16,INK,false),-2);add(c,text(status.equals("pending")?"Por aceptar":status.equals("processing")?"Asignada":"Completada · "+o.optString("txId"),14,GREEN,true),-2);if(status.equals("pending"))add(c,button("Aceptar transacción",()->action(o,"accept","")),48);if(status.equals("processing")){add(c,button("Copiar número",()->{((ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("Destinatario",o.optString("recipientPhone")));Toast.makeText(this,"Número copiado",Toast.LENGTH_SHORT).show();}),48);add(c,text("Envía desde "+o.optString("operator")+" y registra la referencia",14,INK,false),-2);add(c,button("Completar transacción",()->{EditText ref=field("Referencia",InputType.TYPE_CLASS_TEXT);new AlertDialog.Builder(this).setTitle("Confirmar pago realizado").setView(ref).setNegativeButton("Cancelar",null).setPositiveButton("Completar",(d,w)->{String value=ref.getText().toString().trim();if(value.isEmpty())error("Referencia obligatoria");else action(o,"complete",value);}).show();}),48);}}}
        HorizontalScrollView sc=new HorizontalScrollView(this);LinearLayout nav=new LinearLayout(this);nav.setBackgroundColor(Color.WHITE);for(String item:new String[]{"Inicio","Solicitudes","Historial","Contabilidad","Beneficios"}){Button b=button(item,()->{tab=item;render();});b.setTextSize(12);nav.addView(b,new LinearLayout.LayoutParams(dp(110),dp(48)));}sc.addView(nav);root.addView(sc);
    }
    private void action(JSONObject o,String action,String reference){if(loading)return;loading=true;executor.execute(()->{try{api.hispaPayAction(o.optString("id"),action,reference);runOnUiThread(()->{loading=false;refresh(true);});}catch(Exception e){runOnUiThread(()->{loading=false;error(e.getMessage());refresh(false);});}});}
}
