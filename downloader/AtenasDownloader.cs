using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace AtenasDownloader
{
    [DataContract]
    internal class GitHubAsset
    {
        [DataMember(Name = "name")]
        public string Name { get; set; }

        [DataMember(Name = "browser_download_url")]
        public string BrowserDownloadUrl { get; set; }
    }

    [DataContract]
    internal class GitHubRelease
    {
        [DataMember(Name = "tag_name")]
        public string TagName { get; set; }

        [DataMember(Name = "assets")]
        public List<GitHubAsset> Assets { get; set; }
    }

    public class MainForm : Form
    {
        private const string RepoOwner = "the-duck-dev";
        private const string RepoName = "Atenas";

        private CheckBox chkCore;
        private RadioButton rbNsis;
        private RadioButton rbMsi;

        private RadioButton rbOcrNone;
        private RadioButton rbOcrPaddle;
        private RadioButton rbOcrMarker;
        private RadioButton rbOcrBoth;

        private RadioButton rbLeanNone;
        private RadioButton rbLeanOnly;
        private RadioButton rbLeanMathlib;
        private TextBox txtVaultPath;
        private Button btnBrowseVault;

        private ProgressBar progressBar;
        private TextBox txtLog;
        private Button btnInstall;
        private Button btnClose;
        private Label lblStatus;

        public MainForm()
        {
            InitializeUi();
        }

        private void InitializeUi()
        {
            Text = "Atenas Setup Downloader";
            Size = new Size(640, 650);
            MinimumSize = new Size(600, 600);
            StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Segoe UI", 9.5f);
            BackColor = Color.FromArgb(24, 24, 28);
            ForeColor = Color.FromArgb(236, 236, 240);

            var lblTitle = new Label
            {
                Text = "Atenas — Customizable Installer",
                Font = new Font("Segoe UI Semibold", 15f),
                ForeColor = Color.White,
                Location = new Point(20, 16),
                AutoSize = true
            };
            var lblSubtitle = new Label
            {
                Text = "Select the components you want to install from github.com/" + RepoOwner + "/" + RepoName,
                ForeColor = Color.FromArgb(170, 174, 184),
                Location = new Point(22, 46),
                AutoSize = true
            };

            // Group 1: Core App
            var grpCore = CreateGroupBox("1. Core Application", 20, 76, 584, 82);
            chkCore = new CheckBox
            {
                Text = "Install Atenas Desktop App (latest release)",
                Checked = true,
                Location = new Point(14, 24),
                AutoSize = true,
                ForeColor = Color.White
            };
            rbNsis = new RadioButton
            {
                Text = "NSIS Setup (.exe) — Recommended",
                Checked = true,
                Location = new Point(32, 50),
                AutoSize = true,
                ForeColor = Color.FromArgb(210, 214, 222)
            };
            rbMsi = new RadioButton
            {
                Text = "Windows Installer (.msi)",
                Location = new Point(290, 50),
                AutoSize = true,
                ForeColor = Color.FromArgb(210, 214, 222)
            };
            grpCore.Controls.AddRange(new Control[] { chkCore, rbNsis, rbMsi });

            // Group 2: Local Full-PDF OCR
            var grpOcr = CreateGroupBox("2. Local Full-PDF OCR (Optional)", 20, 168, 584, 118);
            rbOcrNone = new RadioButton
            {
                Text = "None — Use built-in PDFium text extraction & optional Cloud Vision LLM",
                Checked = true,
                Location = new Point(14, 24),
                AutoSize = true,
                ForeColor = Color.White
            };
            rbOcrPaddle = new RadioButton
            {
                Text = "PaddleOCR — Fast, lightweight local OCR (creates %LOCALAPPDATA%\\Atenas\\ocr-venv)",
                Location = new Point(14, 47),
                AutoSize = true,
                ForeColor = Color.FromArgb(210, 214, 222)
            };
            rbOcrMarker = new RadioButton
            {
                Text = "Marker — Layout-aware PDF-to-Markdown (heavy ML download, ~2+ GB)",
                Location = new Point(14, 70),
                AutoSize = true,
                ForeColor = Color.FromArgb(210, 214, 222)
            };
            rbOcrBoth = new RadioButton
            {
                Text = "Both (PaddleOCR + Marker)",
                Location = new Point(14, 93),
                AutoSize = true,
                ForeColor = Color.FromArgb(210, 214, 222)
            };
            grpOcr.Controls.AddRange(new Control[] { rbOcrNone, rbOcrPaddle, rbOcrMarker, rbOcrBoth });

            // Group 3: Lean 4
            var grpLean = CreateGroupBox("3. Lean 4 Code Runner (Optional)", 20, 296, 584, 128);
            rbLeanNone = new RadioButton
            {
                Text = "None — Skip Lean 4 installation",
                Checked = true,
                Location = new Point(14, 24),
                AutoSize = true,
                ForeColor = Color.White
            };
            rbLeanOnly = new RadioButton
            {
                Text = "Lean 4 (via elan) — Enables standard Lean 4 proof blocks",
                Location = new Point(14, 47),
                AutoSize = true,
                ForeColor = Color.FromArgb(210, 214, 222)
            };
            rbLeanMathlib = new RadioButton
            {
                Text = "Lean 4 + Mathlib — Also initializes a Lake/Mathlib workspace (multi-GB)",
                Location = new Point(14, 70),
                AutoSize = true,
                ForeColor = Color.FromArgb(210, 214, 222)
            };
            var lblVault = new Label
            {
                Text = "Vault folder:",
                Location = new Point(32, 97),
                AutoSize = true,
                ForeColor = Color.FromArgb(180, 184, 194)
            };
            txtVaultPath = new TextBox
            {
                Location = new Point(114, 94),
                Width = 370,
                Enabled = false,
                BackColor = Color.FromArgb(36, 36, 42),
                ForeColor = Color.White,
                BorderStyle = BorderStyle.FixedSingle
            };
            btnBrowseVault = new Button
            {
                Text = "Browse...",
                Location = new Point(492, 92),
                Width = 78,
                Height = 26,
                Enabled = false,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(52, 54, 64),
                ForeColor = Color.White
            };
            btnBrowseVault.Click += (s, e) =>
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "Select your Atenas Vault folder (Mathlib will be placed in .system/lean/mathlib_env)";
                    if (dlg.ShowDialog() == DialogResult.OK)
                    {
                        txtVaultPath.Text = dlg.SelectedPath;
                    }
                }
            };
            rbLeanMathlib.CheckedChanged += (s, e) =>
            {
                bool on = rbLeanMathlib.Checked;
                txtVaultPath.Enabled = on;
                btnBrowseVault.Enabled = on;
            };
            grpLean.Controls.AddRange(new Control[] { rbLeanNone, rbLeanOnly, rbLeanMathlib, lblVault, txtVaultPath, btnBrowseVault });

            // Progress & Log
            lblStatus = new Label
            {
                Text = "Ready.",
                Location = new Point(20, 432),
                Width = 584,
                ForeColor = Color.FromArgb(170, 200, 255)
            };
            progressBar = new ProgressBar
            {
                Location = new Point(20, 454),
                Width = 584,
                Height = 18,
                Style = ProgressBarStyle.Continuous
            };
            txtLog = new TextBox
            {
                Location = new Point(20, 480),
                Width = 584,
                Height = 84,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Color.FromArgb(16, 16, 20),
                ForeColor = Color.FromArgb(200, 205, 215),
                BorderStyle = BorderStyle.FixedSingle,
                Font = new Font("Consolas", 8.5f)
            };

            btnInstall = new Button
            {
                Text = "Download & Install",
                Location = new Point(384, 574),
                Width = 140,
                Height = 32,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(59, 130, 246),
                ForeColor = Color.White,
                Font = new Font("Segoe UI Semibold", 9.5f)
            };
            btnInstall.Click += async (s, e) => await RunInstallAsync();

            btnClose = new Button
            {
                Text = "Close",
                Location = new Point(530, 574),
                Width = 74,
                Height = 32,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(52, 54, 64),
                ForeColor = Color.White
            };
            btnClose.Click += (s, e) => Close();

            Controls.AddRange(new Control[]
            {
                lblTitle, lblSubtitle, grpCore, grpOcr, grpLean,
                lblStatus, progressBar, txtLog, btnInstall, btnClose
            });
        }

        private static GroupBox CreateGroupBox(string title, int x, int y, int w, int h)
        {
            return new GroupBox
            {
                Text = title,
                Location = new Point(x, y),
                Size = new Size(w, h),
                ForeColor = Color.FromArgb(180, 195, 225)
            };
        }

        private void Log(string message)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(Log), message);
                return;
            }
            txtLog.AppendText("[" + DateTime.Now.ToString("HH:mm:ss") + "] " + message + Environment.NewLine);
        }

        private void SetStatus(string status, int percent = -1)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string, int>(SetStatus), status, percent);
                return;
            }
            lblStatus.Text = status;
            if (percent >= 0 && percent <= 100)
            {
                progressBar.Value = percent;
            }
        }

        private async Task RunInstallAsync()
        {
            if (!chkCore.Checked && rbOcrNone.Checked && rbLeanNone.Checked)
            {
                MessageBox.Show("Select at least one component to install.", "Atenas Downloader", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            if (rbLeanMathlib.Checked && string.IsNullOrWhiteSpace(txtVaultPath.Text))
            {
                MessageBox.Show("Please select your Atenas Vault folder for the Mathlib workspace.", "Atenas Downloader", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            btnInstall.Enabled = false;
            btnClose.Enabled = false;
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;

            try
            {
                if (chkCore.Checked)
                {
                    await InstallCoreAppAsync();
                }

                if (!rbOcrNone.Checked)
                {
                    await InstallOcrAsync(rbOcrPaddle.Checked || rbOcrBoth.Checked, rbOcrMarker.Checked || rbOcrBoth.Checked);
                }

                if (!rbLeanNone.Checked)
                {
                    await InstallLeanAsync(rbLeanMathlib.Checked, txtVaultPath.Text.Trim());
                }

                SetStatus("Installation complete!", 100);
                Log("All selected components finished successfully.");
                MessageBox.Show("Selected components have been installed.", "Atenas Downloader", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                SetStatus("Failed: " + ex.Message, 0);
                Log("ERROR: " + ex.Message);
                MessageBox.Show("Installation failed:\n\n" + ex.Message, "Atenas Downloader", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                btnInstall.Enabled = true;
                btnClose.Enabled = true;
            }
        }

        private async Task InstallCoreAppAsync()
        {
            SetStatus("Fetching latest Atenas release metadata...", 10);
            Log("Querying GitHub Releases for " + RepoOwner + "/" + RepoName + "...");

            string apiUrl = "https://api.github.com/repos/" + RepoOwner + "/" + RepoName + "/releases/latest";
            string json;
            using (var client = CreateWebClient())
            {
                json = await client.DownloadStringTaskAsync(apiUrl);
            }

            var serializer = new DataContractJsonSerializer(typeof(GitHubRelease));
            GitHubRelease release;
            using (var ms = new MemoryStream(Encoding.UTF8.GetBytes(json)))
            {
                release = (GitHubRelease)serializer.ReadObject(ms);
            }

            if (release == null || release.Assets == null || release.Assets.Count == 0)
            {
                throw new Exception("No downloadable assets found on the latest GitHub release.");
            }

            string ext = rbMsi.Checked ? ".msi" : "-setup.exe";
            GitHubAsset installerAsset = null;
            GitHubAsset checksumAsset = null;

            foreach (var asset in release.Assets)
            {
                if (asset.Name != null && asset.Name.EndsWith(ext, StringComparison.OrdinalIgnoreCase))
                {
                    installerAsset = asset;
                }
                if (asset.Name != null && asset.Name.Equals("SHA256SUMS.txt", StringComparison.OrdinalIgnoreCase))
                {
                    checksumAsset = asset;
                }
            }

            if (installerAsset == null)
            {
                throw new Exception("Could not find an installer ending in '" + ext + "' in release " + release.TagName + ".");
            }

            string tempDir = Path.Combine(Path.GetTempPath(), "AtenasSetup");
            Directory.CreateDirectory(tempDir);
            string installerPath = Path.Combine(tempDir, installerAsset.Name);

            SetStatus("Downloading " + installerAsset.Name + "...", 25);
            Log("Downloading " + installerAsset.BrowserDownloadUrl);
            using (var client = CreateWebClient())
            {
                await client.DownloadFileTaskAsync(new Uri(installerAsset.BrowserDownloadUrl), installerPath);
            }

            if (checksumAsset != null)
            {
                SetStatus("Verifying SHA256 checksum...", 35);
                using (var client = CreateWebClient())
                {
                    string sums = await client.DownloadStringTaskAsync(checksumAsset.BrowserDownloadUrl);
                    VerifySha256(installerPath, installerAsset.Name, sums);
                    Log("SHA256 checksum verified.");
                }
            }

            SetStatus("Running Atenas installer...", 45);
            Log("Launching " + installerAsset.Name + "...");
            var psi = new ProcessStartInfo
            {
                FileName = installerPath,
                UseShellExecute = true
            };
            using (var proc = Process.Start(psi))
            {
                if (proc != null)
                {
                    await Task.Run(() => proc.WaitForExit());
                    if (proc.ExitCode != 0)
                    {
                        throw new Exception("Installer exited with code " + proc.ExitCode);
                    }
                }
            }
            Log("Atenas Core App installed.");
        }

        private async Task InstallOcrAsync(bool includePaddle, bool includeMarker)
        {
            SetStatus("Checking Python installation for OCR...", 55);
            string pythonExe = FindPythonExecutable();
            if (pythonExe == null)
            {
                Log("Python 3.10-3.12 not found. Attempting install via winget...");
                await RunCommandAsync("winget", "install -e --id Python.Python.3.11 --accept-package-agreements --accept-source-agreements");
                pythonExe = FindPythonExecutable();
                if (pythonExe == null)
                {
                    throw new Exception("Python could not be found after winget install. Please install Python 3.11 and re-run.");
                }
            }
            Log("Using Python: " + pythonExe);

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string venvDir = Path.Combine(localAppData, "Atenas", "ocr-venv");
            string venvPython = Path.Combine(venvDir, "Scripts", "python.exe");

            if (File.Exists(venvPython) && !IsCompatiblePython(venvPython))
            {
                Log("Existing ocr-venv uses an incompatible Python version; recreating with " + pythonExe + "...");
                Directory.Delete(venvDir, true);
            }

            if (!File.Exists(venvPython))
            {
                SetStatus("Creating OCR virtual environment...", 62);
                Log("Creating venv at " + venvDir);
                await RunCommandAsync(pythonExe, "-m venv \"" + venvDir + "\"");
            }

            SetStatus("Upgrading pip in OCR venv...", 68);
            await RunCommandAsync(venvPython, "-m pip install --upgrade pip");

            if (includePaddle)
            {
                SetStatus("Installing PaddleOCR (this may take a few minutes)...", 74);
                Log("Installing paddlepaddle and paddleocr...");
                await RunCommandAsync(venvPython, "-m pip install paddlepaddle paddleocr");
            }

            if (includeMarker)
            {
                SetStatus("Installing Marker PDF (this may take several minutes)...", 80);
                Log("Installing marker-pdf...");
                await RunCommandAsync(venvPython, "-m pip install marker-pdf");
            }

            Log("OCR environment ready at " + venvPython + " (Atenas will auto-detect it).");
        }

        private async Task InstallLeanAsync(bool includeMathlib, string vaultPath)
        {
            SetStatus("Checking Lean 4 (elan) installation...", 84);
            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string elanBin = Path.Combine(userProfile, ".elan", "bin");
            string elanExe = Path.Combine(elanBin, "elan.exe");
            string lakeExe = Path.Combine(elanBin, "lake.exe");

            if (!File.Exists(elanExe))
            {
                SetStatus("Downloading elan (Lean 4 toolchain manager)...", 86);
                string tempDir = Path.Combine(Path.GetTempPath(), "AtenasElan");
                Directory.CreateDirectory(tempDir);
                string zipPath = Path.Combine(tempDir, "elan-init.zip");
                string url = "https://github.com/leanprover/elan/releases/latest/download/elan-init-x86_64-pc-windows-msvc.zip";
                Log("Downloading " + url);
                using (var client = CreateWebClient())
                {
                    await client.DownloadFileTaskAsync(new Uri(url), zipPath);
                }

                string extractDir = Path.Combine(tempDir, "extracted");
                if (Directory.Exists(extractDir)) Directory.Delete(extractDir, true);
                ZipFile.ExtractToDirectory(zipPath, extractDir);
                string initExe = Path.Combine(extractDir, "elan-init.exe");

                SetStatus("Installing Lean 4 stable toolchain via elan...", 90);
                Log("Running elan-init.exe -y --default-toolchain leanprover/lean4:stable");
                await RunCommandAsync(initExe, "-y --default-toolchain leanprover/lean4:stable");
            }
            else
            {
                Log("elan already installed at " + elanExe);
            }

            if (includeMathlib)
            {
                SetStatus("Initializing Mathlib workspace (this may take several minutes)...", 94);
                string leanDir = Path.Combine(vaultPath, ".system", "lean");
                Directory.CreateDirectory(leanDir);
                string mathlibDir = Path.Combine(leanDir, "mathlib_env");

                if (!Directory.Exists(mathlibDir))
                {
                    Log("Creating Lake Mathlib project at " + mathlibDir);
                    await RunCommandAsync(lakeExe, "new mathlib_env math", leanDir);
                }

                Log("Fetching prebuilt Mathlib cache (lake exe cache get)...");
                await RunCommandAsync(lakeExe, "exe cache get", mathlibDir);
            }
        }

        private static WebClient CreateWebClient()
        {
            var client = new WebClient();
            client.Headers.Add("User-Agent", "Atenas-Downloader/0.1.0");
            return client;
        }

        private static void VerifySha256(string filePath, string fileName, string sumsContent)
        {
            string expected = null;
            foreach (string rawLine in sumsContent.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string line = rawLine.Trim();
                if (line.EndsWith(fileName, StringComparison.OrdinalIgnoreCase))
                {
                    string[] parts = line.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                    if (parts.Length >= 2)
                    {
                        expected = parts[0].Trim();
                        break;
                    }
                }
            }

            if (string.IsNullOrEmpty(expected)) return;

            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(filePath))
            {
                byte[] hash = sha.ComputeHash(stream);
                string actual = BitConverter.ToString(hash).Replace("-", "").ToLowerInvariant();
                if (!actual.Equals(expected, StringComparison.OrdinalIgnoreCase))
                {
                    throw new Exception("SHA256 mismatch for " + fileName + ". Expected " + expected + ", got " + actual);
                }
            }
        }

        private static bool IsCompatiblePython(string pythonExe)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = pythonExe,
                    Arguments = "-c \"import sys, platform; ok = (3,10) <= sys.version_info[:2] <= (3,12) and platform.architecture()[0] == '64bit'; print('OK' if ok else 'NO')\"",
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (var p = Process.Start(psi))
                {
                    if (p != null)
                    {
                        string output = p.StandardOutput.ReadToEnd().Trim();
                        p.WaitForExit(3000);
                        return p.ExitCode == 0 && output == "OK";
                    }
                }
            }
            catch { }
            return false;
        }

        private static string TryResolvePyLauncher(string versionFlag)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "py",
                    Arguments = versionFlag + " -c \"import sys; print(sys.executable)\"",
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (var p = Process.Start(psi))
                {
                    if (p != null)
                    {
                        string exe = p.StandardOutput.ReadToEnd().Trim();
                        p.WaitForExit(3000);
                        if (p.ExitCode == 0 && File.Exists(exe) && IsCompatiblePython(exe))
                        {
                            return exe;
                        }
                    }
                }
            }
            catch { }
            return null;
        }

        private static string FindPythonExecutable()
        {
            foreach (string flag in new[] { "-3.11", "-3.12", "-3.10" })
            {
                string resolved = TryResolvePyLauncher(flag);
                if (resolved != null) return resolved;
            }

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string[] candidates = new[]
            {
                Path.Combine(localAppData, "Programs", "Python", "Python311", "python.exe"),
                Path.Combine(localAppData, "Programs", "Python", "Python312", "python.exe"),
                Path.Combine(localAppData, "Programs", "Python", "Python310", "python.exe"),
                Path.Combine(programFiles, "Python311", "python.exe"),
                Path.Combine(programFiles, "Python312", "python.exe"),
                Path.Combine(programFiles, "Python310", "python.exe"),
                "python",
                "python3"
            };

            foreach (string candidate in candidates)
            {
                if (IsCompatiblePython(candidate))
                {
                    return candidate;
                }
            }
            return null;
        }

        private async Task RunCommandAsync(string exe, string args, string workingDir = null)
        {
            Log("> " + exe + " " + args);
            await Task.Run(() =>
            {
                var psi = new ProcessStartInfo
                {
                    FileName = exe,
                    Arguments = args,
                    WorkingDirectory = string.IsNullOrEmpty(workingDir) ? Environment.CurrentDirectory : workingDir,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };

                using (var proc = new Process { StartInfo = psi })
                {
                    proc.OutputDataReceived += (s, e) => { if (!string.IsNullOrEmpty(e.Data)) Log(e.Data); };
                    proc.ErrorDataReceived += (s, e) => { if (!string.IsNullOrEmpty(e.Data)) Log(e.Data); };
                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    proc.WaitForExit();
                    if (proc.ExitCode != 0)
                    {
                        throw new Exception("Command exited with code " + proc.ExitCode + ": " + exe + " " + args);
                    }
                }
            });
        }

        [STAThread]
        public static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
