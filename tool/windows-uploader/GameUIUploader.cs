using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class GameUIUploader {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static readonly Encoding Utf8 = new UTF8Encoding(false);

    [STAThread]
    static void Main(string[] args) {
        Application.EnableVisualStyles();
        try {
            if (args.Length == 0) { Install(); return; }
            Uri call = new Uri(args[0]);
            if (call.Scheme != "gameui-upload" || call.Host != "open") throw new Exception("无效的上传链接");
            var query = HttpUtility.ParseQueryString(call.Query);
            Uri server = new Uri(query["url"]);
            if ((server.Scheme != "http" && server.Scheme != "https") || server.UserInfo.Length != 0 ||
                !System.Text.RegularExpressions.Regex.IsMatch(server.AbsolutePath, @"/transfer/[0-9a-f-]{36}/$") ||
                !System.Text.RegularExpressions.Regex.IsMatch(query["token"] ?? "", "^[0-9a-f]{64}$")) throw new Exception("无效的上传任务");
            using (var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })) {
                http.BaseAddress = server;
                http.Timeout = System.Threading.Timeout.InfiniteTimeSpan;
                http.DefaultRequestHeaders.Add("X-Upload-Ticket", query["token"]);
                using (var dialog = new OpenFileDialog { Title = "上传设计稿到 " + server.Authority,
                    Filter = "设计稿和图片|*.psd;*.psb;*.png;*.jpg;*.jpeg;*.webp", CheckFileExists = true }) {
                    if (dialog.ShowDialog() != DialogResult.OK) { Post(http,"cancel",new StringContent("{}",Utf8,"application/json")); return; }
                    Upload(http,dialog.FileName);
                }
            }
        } catch(Exception ex) { MessageBox.Show(ex.GetBaseException().Message,"GameUI 上传助手",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
    }

    static void Install() {
        string dir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"GameUI","Uploader");
        Directory.CreateDirectory(dir);
        string exe=Path.Combine(dir,"GameUI-Uploader.exe"), current=Application.ExecutablePath;
        if (!String.Equals(exe,current,StringComparison.OrdinalIgnoreCase)) File.Copy(current,exe,true);
        using (var key=Registry.CurrentUser.CreateSubKey(@"Software\Classes\gameui-upload")) {
            key.SetValue("","URL:GameUI Upload"); key.SetValue("URL Protocol","");
            using(var command=key.CreateSubKey(@"shell\open\command")) command.SetValue("","\""+exe+"\" \"%1\"");
        }
        MessageBox.Show("安装完成。回到 GameUI，点击“后台上传…”即可选择文件。","GameUI 上传助手");
    }

    static string Post(HttpClient http,string step,HttpContent content) {
        using(content)
        using(var result=http.PostAsync(step,content).GetAwaiter().GetResult()) {
            string text=result.Content.ReadAsStringAsync().GetAwaiter().GetResult();
            if (!result.IsSuccessStatusCode) {
                var err=Json.DeserializeObject(text) as Dictionary<string,object>;
                throw new IOException(err!=null && err.ContainsKey("error") ? (string)err["error"] : "上传失败 HTTP "+(int)result.StatusCode);
            }
            return text;
        }
    }

    static uint[] Gear() {
        var table=new uint[256]; uint seed=0x9e3779b9;
        for(int i=0;i<table.Length;i++){seed^=seed<<13;seed^=seed>>17;seed^=seed<<5;table[i]=seed;}
        return table;
    }
    static void Append(List<long[]> ranges,long start,long length) {
        long[] last=ranges.Count>0?ranges[ranges.Count-1]:null;
        if(last!=null && (start<0 ? last[0]<0 : last[0]>=0 && last[0]+last[1]==start)) last[1]+=length;
        else ranges.Add(new long[]{start,length});
    }
    // The window and Gear boundaries match public/shared/source-chunks.js. Keep the
    // file handle open through upload so another application cannot replace the data.
    static void Diff(FileStream file,object[] parts,List<long[]> recipe,List<long[]> changed) {
        var offsets=new Dictionary<string,Queue<long>>(StringComparer.Ordinal);
        foreach(object[] part in parts) {
            string hash=(string)part[1]; Queue<long> positions;
            if(!offsets.TryGetValue(hash,out positions)) offsets[hash]=positions=new Queue<long>();
            positions.Enqueue(Convert.ToInt64(part[0]));
        }
        uint[] gear=Gear(); byte[] window=new byte[8*1024*1024]; long pos=0;
        using(var sha=SHA256.Create()) while(pos<file.Length) {
            file.Position=pos; int size=(int)Math.Min(window.Length,file.Length-pos), used=0;
            while(used<size){int n=file.Read(window,used,size-used);if(n==0)throw new EndOfStreamException();used+=n;}
            for(int i=0;i<size;) {
                int limit=Math.Min(i+131072,size), end=Math.Min(i+8192,limit);uint rolling=0;
                while(end<limit){rolling=(rolling<<1)+gear[window[end++]];if((rolling&0x7fff)==0)break;}
                int length=end-i;
                if(end==size && pos+length<file.Length) break;
                string key=BitConverter.ToString(sha.ComputeHash(window,i,length)).Replace("-","").ToLowerInvariant();
                Queue<long> hits;long offset=offsets.TryGetValue(key,out hits)&&hits.Count>0?hits.Dequeue():-1;
                Append(recipe,offset,length);if(offset<0)Append(changed,pos,length);
                pos+=length;i=end;
            }
        }
    }

    sealed class FileRanges : HttpContent {
        readonly FileStream file; readonly List<long[]> ranges;
        public FileRanges(FileStream file,List<long[]> ranges){this.file=file;this.ranges=ranges;}
        protected override bool TryComputeLength(out long size){size=0;foreach(var r in ranges)size+=r[1];return true;}
        protected override async Task SerializeToStreamAsync(Stream output,TransportContext context) {
            byte[] buffer=new byte[1024*1024];
            foreach(var range in ranges){file.Position=range[0];long left=range[1];while(left>0){
                int n=await file.ReadAsync(buffer,0,(int)Math.Min(left,buffer.Length)).ConfigureAwait(false);
                if(n==0)throw new EndOfStreamException();await output.WriteAsync(buffer,0,n).ConfigureAwait(false);left-=n;
            }}
        }
    }

    static void Upload(HttpClient http,string path) {
        string name=Path.GetFileName(path);
        using(var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read))
        using(var form=new MultipartFormDataContent()) {
            var ranges=new List<long[]>();
            var basis=Json.DeserializeObject(Post(http,"basis",new StringContent(Json.Serialize(new {name=name}),Utf8,"application/json"))) as Dictionary<string,object>;
            if(basis!=null && file.Length>0 && (name.EndsWith(".psd",StringComparison.OrdinalIgnoreCase)||name.EndsWith(".psb",StringComparison.OrdinalIgnoreCase))) {
                var recipe=new List<long[]>(); Diff(file,(object[])basis["parts"],recipe,ranges);
                form.Add(new StringContent(Json.Serialize(recipe)),"ranges");
                form.Add(new StringContent(file.Length.ToString()),"sourceSize");
                form.Add(new StringContent(basis["release"].ToString()),"reuseRelease");
                form.Add(new StringContent((string)basis["hash"]),"reuseHash");
            } else Append(ranges,0,file.Length);
            // Keep the header ASCII for .NET Framework multipart compatibility.
            form.Add(new StringContent(name,Utf8),"nativeName");
            form.Add(new FileRanges(file,ranges),"source","source"+Path.GetExtension(name));
            Post(http,"upload",form);
        }
    }
}
