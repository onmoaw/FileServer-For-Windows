using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Server.IISIntegration;
using System.Net;
using System.Text.Json;

var builder = WebApplication.CreateBuilder(args);

var fileServerSection = builder.Configuration.GetSection("FileServer");
var rootPath = fileServerSection["RootPath"] ?? @"F:\FTP";
var uploadPath = fileServerSection["UploadPath"] ?? Path.Combine(rootPath, "Uploads");
var metadataPath = fileServerSection["MetadataPath"] ?? Path.Combine(rootPath, ".metadata.json");
var downloadHistoryPath = fileServerSection["DownloadHistoryPath"] ?? Path.Combine(rootPath, ".download-history.json");
var uploadHistoryPath = fileServerSection["UploadHistoryPath"] ?? Path.Combine(rootPath, ".upload-history.json");

var uploadLimitBytesPerSecond = fileServerSection.GetValue<long?>("UploadLimitBytesPerSecond") ?? 3L * 1024 * 1024;
var downloadLimitBytesPerSecond = fileServerSection.GetValue<long?>("DownloadLimitBytesPerSecond") ?? 3L * 1024 * 1024;
var maxUploadFileSize = fileServerSection.GetValue<long?>("MaxUploadFileSizeBytes") ?? 3L * 1024 * 1024 * 1024;
var maxHistoryEntries = fileServerSection.GetValue<int?>("MaxHistoryEntries") ?? 5000;

builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders =
        ForwardedHeaders.XForwardedFor |
        ForwardedHeaders.XForwardedProto;
});

builder.Services.Configure<FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = maxUploadFileSize;
});

builder.Services.Configure<IISServerOptions>(options =>
{
    options.MaxRequestBodySize = maxUploadFileSize;
});

builder.WebHost.ConfigureKestrel(options =>
{
    options.Limits.MaxRequestBodySize = maxUploadFileSize;
});

var app = builder.Build();
app.UseForwardedHeaders();
app.UseDefaultFiles();
app.UseStaticFiles();

var uploadLimiter = new SharedBandwidthLimiter(uploadLimitBytesPerSecond);
var downloadLimiter = new SharedBandwidthLimiter(downloadLimitBytesPerSecond);
var metadataLock = new SemaphoreSlim(1, 1);
var downloadHistoryLock = new SemaphoreSlim(1, 1);
var uploadHistoryLock = new SemaphoreSlim(1, 1);
var jsonOptions = new JsonSerializerOptions { WriteIndented = true };

// ============================================================
// SECURITY & STORAGE HELPERS
// ============================================================

string GetSafePath(string? relativePath)
{
    relativePath ??= "";
    relativePath = relativePath.Replace('/', Path.DirectorySeparatorChar);
    relativePath = relativePath.TrimStart(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

    var root = Path.GetFullPath(rootPath);
    var combined = Path.GetFullPath(Path.Combine(root, relativePath));

    if (!combined.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
        && !string.Equals(combined, root, StringComparison.OrdinalIgnoreCase))
    {
        throw new UnauthorizedAccessException("Invalid file path.");
    }

    return combined;
}

string GetSafeUploadPath(string? relativePath)
{
    relativePath = (relativePath ?? "").Replace('\\', '/').Trim();

    if (string.IsNullOrWhiteSpace(relativePath) ||
        relativePath.StartsWith('/') ||
        Path.IsPathRooted(relativePath))
    {
        throw new UnauthorizedAccessException("Invalid upload path.");
    }

    var segments = relativePath.Split('/', StringSplitOptions.RemoveEmptyEntries);

    if (segments.Length == 0 || segments.Any(segment =>
        segment == "." || segment == ".." ||
        segment.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
        segment.Contains(':')))
    {
        throw new UnauthorizedAccessException("Invalid upload path.");
    }

    var uploadRoot = Path.GetFullPath(uploadPath);
    var destination = Path.GetFullPath(Path.Combine(uploadRoot, Path.Combine(segments)));

    if (!destination.StartsWith(uploadRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
    {
        throw new UnauthorizedAccessException("Upload path is outside the Uploads folder.");
    }

    return destination;
}

static async Task WriteJsonAtomicallyAsync<T>(string path, T value, JsonSerializerOptions options)
{
    var directory = Path.GetDirectoryName(path);
    if (!string.IsNullOrEmpty(directory))
        Directory.CreateDirectory(directory);

    var tempPath = $"{path}.{Guid.NewGuid():N}.tmp";
    var json = JsonSerializer.Serialize(value, options);

    await File.WriteAllTextAsync(tempPath, json);
    File.Move(tempPath, path, overwrite: true);
}

async Task<Dictionary<string, UploadMetadata>> LoadMetadataUnsafe()
{
    try
    {
        if (!File.Exists(metadataPath))
            return new Dictionary<string, UploadMetadata>(StringComparer.OrdinalIgnoreCase);

        var json = await File.ReadAllTextAsync(metadataPath);
        if (string.IsNullOrWhiteSpace(json))
            return new Dictionary<string, UploadMetadata>(StringComparer.OrdinalIgnoreCase);

        return JsonSerializer.Deserialize<Dictionary<string, UploadMetadata>>(json)
               ?? new Dictionary<string, UploadMetadata>(StringComparer.OrdinalIgnoreCase);
    }
    catch (Exception ex)
    {
        app.Logger.LogError(ex, "Failed to load metadata from {Path}", metadataPath);
        return new Dictionary<string, UploadMetadata>(StringComparer.OrdinalIgnoreCase);
    }
}

async Task<Dictionary<string, UploadMetadata>> LoadMetadataSafe()
{
    await metadataLock.WaitAsync();
    try
    {
        return await LoadMetadataUnsafe();
    }
    finally
    {
        metadataLock.Release();
    }
}

async Task UpdateMetadataAsync(Dictionary<string, UploadMetadata> additions)
{
    if (additions.Count == 0)
        return;

    await metadataLock.WaitAsync();
    try
    {
        var metadata = await LoadMetadataUnsafe();
        foreach (var kvp in additions)
            metadata[kvp.Key] = kvp.Value;

        await WriteJsonAtomicallyAsync(metadataPath, metadata, jsonOptions);
    }
    finally
    {
        metadataLock.Release();
    }
}

async Task<List<DownloadHistoryEntry>> LoadDownloadHistoryUnsafe()
{
    try
    {
        if (!File.Exists(downloadHistoryPath))
            return new List<DownloadHistoryEntry>();

        var json = await File.ReadAllTextAsync(downloadHistoryPath);
        if (string.IsNullOrWhiteSpace(json))
            return new List<DownloadHistoryEntry>();

        return JsonSerializer.Deserialize<List<DownloadHistoryEntry>>(json)
               ?? new List<DownloadHistoryEntry>();
    }
    catch (Exception ex)
    {
        app.Logger.LogError(ex, "Failed to load download history from {Path}", downloadHistoryPath);
        return new List<DownloadHistoryEntry>();
    }
}

async Task<List<DownloadHistoryEntry>> LoadDownloadHistorySafe()
{
    await downloadHistoryLock.WaitAsync();
    try
    {
        return await LoadDownloadHistoryUnsafe();
    }
    finally
    {
        downloadHistoryLock.Release();
    }
}

async Task AddDownloadHistory(
    string fileName,
    string downloader,
    string ipAddress,
    string deviceName)
{
    await downloadHistoryLock.WaitAsync();
    try
    {
        var history = await LoadDownloadHistoryUnsafe();
        var now = DateTime.Now;

        // Collapse rapid duplicate GET requests (e.g. download managers / browser probes)
        // for the same file, downloader, and IP within a 5-second window.
        var isDuplicate = history.Any(entry =>
            string.Equals(entry.FileName, fileName, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(entry.Downloader, downloader, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(entry.IpAddress, ipAddress, StringComparison.OrdinalIgnoreCase) &&
            Math.Abs((now - entry.DownloadedAt).TotalSeconds) < 5);

        if (isDuplicate)
            return;

        history.Add(new DownloadHistoryEntry
        {
            FileName = fileName,
            Downloader = downloader,
            DownloadedAt = now,
            IpAddress = ipAddress,
            DeviceName = deviceName
        });

        if (history.Count > maxHistoryEntries)
        {
            history = history
                .OrderByDescending(x => x.DownloadedAt)
                .Take(maxHistoryEntries)
                .OrderBy(x => x.DownloadedAt)
                .ToList();
        }

        await WriteJsonAtomicallyAsync(downloadHistoryPath, history, jsonOptions);
    }
    finally
    {
        downloadHistoryLock.Release();
    }
}

async Task<List<UploadHistoryEntry>> LoadUploadHistoryUnsafe()
{
    try
    {
        if (!File.Exists(uploadHistoryPath))
            return new List<UploadHistoryEntry>();

        var json = await File.ReadAllTextAsync(uploadHistoryPath);
        if (string.IsNullOrWhiteSpace(json))
            return new List<UploadHistoryEntry>();

        return JsonSerializer.Deserialize<List<UploadHistoryEntry>>(json)
               ?? new List<UploadHistoryEntry>();
    }
    catch (Exception ex)
    {
        app.Logger.LogError(ex, "Failed to load upload history from {Path}", uploadHistoryPath);
        return new List<UploadHistoryEntry>();
    }
}

async Task<List<UploadHistoryEntry>> LoadUploadHistorySafe()
{
    await uploadHistoryLock.WaitAsync();
    try
    {
        return await LoadUploadHistoryUnsafe();
    }
    finally
    {
        uploadHistoryLock.Release();
    }
}

async Task AddUploadHistoryBatch(
    IEnumerable<string> fileNames,
    string uploader,
    string ipAddress,
    string deviceName)
{
    var files = fileNames.ToList();
    if (files.Count == 0)
        return;

    await uploadHistoryLock.WaitAsync();
    try
    {
        var history = await LoadUploadHistoryUnsafe();
        var now = DateTime.Now;

        foreach (var fileName in files)
        {
            history.Add(new UploadHistoryEntry
            {
                FileName = fileName,
                Uploader = uploader,
                UploadedAt = now,
                IpAddress = ipAddress,
                DeviceName = deviceName
            });
        }

        if (history.Count > maxHistoryEntries)
        {
            history = history
                .OrderByDescending(x => x.UploadedAt)
                .Take(maxHistoryEntries)
                .OrderBy(x => x.UploadedAt)
                .ToList();
        }

        await WriteJsonAtomicallyAsync(uploadHistoryPath, history, jsonOptions);
    }
    finally
    {
        uploadHistoryLock.Release();
    }
}

static string GetClientIpAddress(HttpContext context)
{
    var ip = context.Connection.RemoteIpAddress;
    if (ip is null)
        return "Unknown";

    if (ip.IsIPv4MappedToIPv6)
        ip = ip.MapToIPv4();

    return ip.ToString();
}

static async Task<string> GetDeviceNameAsync(string ipAddress)
{
    if (string.IsNullOrWhiteSpace(ipAddress) ||
        ipAddress == "Unknown" ||
        !IPAddress.TryParse(ipAddress, out var parsedIp))
    {
        return "Unknown";
    }

    if (IPAddress.IsLoopback(parsedIp))
        return Environment.MachineName;

    try
    {
        var hostEntry = await Dns.GetHostEntryAsync(parsedIp)
            .WaitAsync(TimeSpan.FromMilliseconds(600));

        return string.IsNullOrWhiteSpace(hostEntry.HostName)
            ? "Unknown"
            : hostEntry.HostName;
    }
    catch
    {
        return "Unknown";
    }
}

static bool IsHiddenSystemFileName(string fileName) =>
    fileName.Equals("web.config", StringComparison.OrdinalIgnoreCase) ||
    fileName.Equals("Desktop.ini", StringComparison.OrdinalIgnoreCase) ||
    fileName.Equals(".metadata.json", StringComparison.OrdinalIgnoreCase) ||
    fileName.Equals(".download-history.json", StringComparison.OrdinalIgnoreCase) ||
    fileName.Equals(".upload-history.json", StringComparison.OrdinalIgnoreCase);

// ============================================================
// FILE LISTING API
// ============================================================

app.MapGet("/api/files", async (string? path) =>
{
    try
    {
        var directory = GetSafePath(path);

        if (!Directory.Exists(directory))
        {
            return Results.NotFound(new { message = "Directory not found." });
        }

        var items = new List<object>();
        var metadata = await LoadMetadataSafe();

        foreach (var folder in Directory.GetDirectories(directory))
        {
            var info = new DirectoryInfo(folder);
            if (info.Attributes.HasFlag(FileAttributes.Hidden) ||
                info.Attributes.HasFlag(FileAttributes.System))
                continue;

            items.Add(new
            {
                name = info.Name,
                type = "folder",
                size = (long?)null,
                modified = info.LastWriteTime,
                path = Path.GetRelativePath(rootPath, folder).Replace('\\', '/')
            });
        }

        foreach (var file in Directory.GetFiles(directory))
        {
            var info = new FileInfo(file);
            if (IsHiddenSystemFileName(info.Name) ||
                info.Attributes.HasFlag(FileAttributes.Hidden) ||
                info.Attributes.HasFlag(FileAttributes.System))
                continue;

            var relPath = Path.GetRelativePath(rootPath, file).Replace('\\', '/');
            items.Add(new
            {
                name = info.Name,
                type = "file",
                size = info.Length,
                modified = info.LastWriteTime,
                path = relPath,
                uploader = metadata.TryGetValue(relPath, out var fileMetadata) ? fileMetadata.Uploader : ""
            });
        }

        return Results.Ok(items);
    }
    catch (UnauthorizedAccessException)
    {
        return Results.StatusCode(403);
    }
});

// ============================================================
// FILE DOWNLOAD
// ============================================================

app.MapMethods("/api/download", new[] { HttpMethods.Get, HttpMethods.Head }, async (
    HttpRequest request,
    string path,
    string? downloader) =>
{
    try
    {
        downloader = downloader?.Trim();

        if (string.IsNullOrWhiteSpace(downloader))
            return Results.BadRequest(new { message = "Please enter your name before downloading." });

        if (downloader.Length > 100)
            return Results.BadRequest(new { message = "Downloader name is too long." });

        var filePath = GetSafePath(path);
        var fileName = Path.GetFileName(filePath);

        if (IsHiddenSystemFileName(fileName) || !File.Exists(filePath))
            return Results.NotFound();

        if (HttpMethods.IsHead(request.Method))
            return Results.Ok();

        if (HttpMethods.IsGet(request.Method))
        {
            var ipAddress = GetClientIpAddress(request.HttpContext);
            var recordedPath = Path.GetRelativePath(rootPath, filePath).Replace('\\', '/');

            try
            {
                var deviceName = await GetDeviceNameAsync(ipAddress);
                await AddDownloadHistory(recordedPath, downloader, ipAddress, deviceName);
            }
            catch (Exception ex)
            {
                app.Logger.LogError(ex, "Failed to record download history for {File} by {Downloader}", recordedPath, downloader);
            }
        }

        var extension = Path.GetExtension(filePath).ToLowerInvariant();
        var contentType = extension switch
        {
            ".pdf" => "application/pdf",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".png" => "image/png",
            ".gif" => "image/gif",
            ".webp" => "image/webp",
            ".txt" => "text/plain",
            ".html" or ".htm" => "text/html",
            ".mp4" => "video/mp4",
            ".mp3" => "audio/mpeg",
            ".zip" => "application/zip",
            _ => "application/octet-stream"
        };

        var fileStream = new FileStream(
            filePath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.Read,
            64 * 1024,
            FileOptions.Asynchronous | FileOptions.SequentialScan);

        var throttledStream = new ThrottledReadStream(fileStream, downloadLimiter);

        return Results.Stream(throttledStream, contentType, fileName, enableRangeProcessing: false);
    }
    catch (UnauthorizedAccessException)
    {
        return Results.StatusCode(403);
    }
});

// ============================================================
// DOWNLOAD HISTORY API
// ============================================================

app.MapGet("/api/download-history", async () =>
{
    var history = await LoadDownloadHistorySafe();
    return Results.Ok(history.OrderByDescending(x => x.DownloadedAt).ToList());
});

app.MapGet("/api/upload-history", async () =>
{
    var history = await LoadUploadHistorySafe();
    return Results.Ok(history.OrderByDescending(x => x.UploadedAt).ToList());
});

// ============================================================
// UPLOAD
// ============================================================

app.MapPost("/api/upload", async (HttpRequest request) =>
{
    try
    {
        Directory.CreateDirectory(uploadPath);

        var form = await request.ReadFormAsync();
        var uploader = form["uploader"].FirstOrDefault()?.Trim();
        var requestedRelativePath = form["relativePath"].FirstOrDefault();

        if (string.IsNullOrWhiteSpace(uploader))
            return Results.BadRequest(new { message = "Please enter your name." });

        if (uploader.Length > 100)
            return Results.BadRequest(new { message = "Uploader name is too long." });

        if (form.Files.Count == 0)
            return Results.BadRequest(new { message = "No files selected." });

        var totalIncomingBytes = form.Files.Sum(f => Math.Max(0, f.Length));
        var driveRoot = Path.GetPathRoot(Path.GetFullPath(uploadPath));
        if (!string.IsNullOrEmpty(driveRoot))
        {
            var driveInfo = new DriveInfo(driveRoot);
            const long safetyBufferBytes = 100L * 1024 * 1024; // 100 MB safety margin
            if (driveInfo.IsReady && driveInfo.AvailableFreeSpace < totalIncomingBytes + safetyBufferBytes)
            {
                return Results.Json(
                    new { message = "Insufficient disk space on the server to store this upload." },
                    statusCode: StatusCodes.Status507InsufficientStorage);
            }
        }

        var uploaded = new List<string>();
        var newMetadata = new Dictionary<string, UploadMetadata>(StringComparer.OrdinalIgnoreCase);

        foreach (var file in form.Files)
        {
            if (file.Length <= 0)
                continue;

            if (file.Length > maxUploadFileSize)
            {
                return Results.BadRequest(new
                {
                    message = $"File '{file.FileName}' exceeds the maximum allowed size."
                });
            }

            var relativePath = string.IsNullOrWhiteSpace(requestedRelativePath)
                ? Path.GetFileName(file.FileName)
                : requestedRelativePath.Trim();

            relativePath = relativePath.Replace('\\', '/');
            var suppliedFileName = Path.GetFileName(file.FileName);
            if (string.IsNullOrWhiteSpace(suppliedFileName))
                continue;

            var pathSegments = relativePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
            if (pathSegments.Length == 0)
                return Results.BadRequest(new { message = "Invalid upload path." });

            pathSegments[^1] = suppliedFileName;
            relativePath = string.Join('/', pathSegments);

            string destination;
            try
            {
                destination = GetSafeUploadPath(relativePath);
            }
            catch (UnauthorizedAccessException)
            {
                return Results.BadRequest(new { message = $"Invalid folder path for '{suppliedFileName}'." });
            }

            var destinationDirectory = Path.GetDirectoryName(destination)!;
            Directory.CreateDirectory(destinationDirectory);

            var finalFileName = Path.GetFileName(destination);
            if (File.Exists(destination))
            {
                var name = Path.GetFileNameWithoutExtension(finalFileName);
                var extension = Path.GetExtension(finalFileName);
                var counter = 1;

                do
                {
                    finalFileName = $"{name} ({counter}){extension}";
                    destination = Path.Combine(destinationDirectory, finalFileName);
                    counter++;
                }
                while (File.Exists(destination));
            }

            try
            {
                await using (var stream = new FileStream(
                    destination,
                    FileMode.CreateNew,
                    FileAccess.Write,
                    FileShare.None,
                    64 * 1024,
                    FileOptions.Asynchronous | FileOptions.SequentialScan))
                await using (var input = file.OpenReadStream())
                {
                    await CopyWithThrottleAsync(input, stream, uploadLimiter);
                }
            }
            catch
            {
                if (File.Exists(destination))
                {
                    try { File.Delete(destination); } catch { }
                }
                throw;
            }

            var metadataKey = Path.GetRelativePath(rootPath, destination).Replace('\\', '/');
            newMetadata[metadataKey] = new UploadMetadata
            {
                Uploader = uploader,
                UploadedAt = DateTime.Now
            };

            uploaded.Add(metadataKey);
        }

        await UpdateMetadataAsync(newMetadata);

        try
        {
            var ipAddress = GetClientIpAddress(request.HttpContext);
            var deviceName = await GetDeviceNameAsync(ipAddress);
            await AddUploadHistoryBatch(uploaded, uploader, ipAddress, deviceName);
        }
        catch (Exception ex)
        {
            app.Logger.LogError(ex, "Failed to record upload history for {Uploader}", uploader);
        }

        return Results.Ok(new
        {
            message = $"{uploaded.Count} file(s) uploaded successfully.",
            files = uploaded
        });
    }
    catch (Exception ex)
    {
        app.Logger.LogError(ex, "Upload error");
        return Results.Problem(
            detail: "An unexpected error occurred during upload.",
            title: "Upload Error",
            statusCode: 500);
    }
});

// ============================================================
// FILE PREVIEW
// ============================================================

app.MapGet("/api/image-preview", (string path) =>
{
    try
    {
        var filePath = GetSafePath(path);
        if (!File.Exists(filePath))
            return Results.NotFound();

        var extension = Path.GetExtension(filePath).ToLowerInvariant();
        var contentType = extension switch
        {
            ".jpg" or ".jpeg" => "image/jpeg",
            ".png" => "image/png",
            ".gif" => "image/gif",
            ".webp" => "image/webp",
            _ => null
        };

        if (contentType is null)
            return Results.BadRequest();

        return Results.File(filePath, contentType);
    }
    catch (UnauthorizedAccessException)
    {
        return Results.StatusCode(403);
    }
});

app.MapGet("/api/preview", async (string path) =>
{
    try
    {
        var filePath = GetSafePath(path);
        if (!File.Exists(filePath))
            return Results.NotFound();

        var extension = Path.GetExtension(filePath).ToLowerInvariant();
        var allowedExtensions = new[] { ".txt", ".csv", ".json", ".xml", ".log", ".md" };

        if (!allowedExtensions.Contains(extension))
            return Results.BadRequest();

        const int maxPreviewLength = 5000;

        await using var stream = new FileStream(
            filePath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.ReadWrite);

        using var reader = new StreamReader(stream);
        var buffer = new char[maxPreviewLength];
        var charsRead = await reader.ReadAsync(buffer, 0, buffer.Length);

        return Results.Text(new string(buffer, 0, charsRead), "text/plain");
    }
    catch (UnauthorizedAccessException)
    {
        return Results.StatusCode(403);
    }
});

app.Run();

// ============================================================
// THROTTLED UPLOAD & MODELS
// ============================================================

static async Task CopyWithThrottleAsync(
    Stream input,
    Stream output,
    SharedBandwidthLimiter limiter)
{
    const int bufferSize = 64 * 1024;
    var buffer = new byte[bufferSize];
    int bytesRead;

    while ((bytesRead = await input.ReadAsync(buffer, 0, buffer.Length)) > 0)
    {
        await limiter.WaitAsync(bytesRead);
        await output.WriteAsync(buffer, 0, bytesRead);
    }
}

class DownloadHistoryEntry
{
    public string FileName { get; set; } = "";
    public string Downloader { get; set; } = "";
    public DateTime DownloadedAt { get; set; }
    public string IpAddress { get; set; } = "";
    public string DeviceName { get; set; } = "";
}

class UploadHistoryEntry
{
    public string FileName { get; set; } = "";
    public string Uploader { get; set; } = "";
    public DateTime UploadedAt { get; set; }
    public string IpAddress { get; set; } = "";
    public string DeviceName { get; set; } = "";
}

class UploadMetadata
{
    public string Uploader { get; set; } = "";
    public DateTime UploadedAt { get; set; }
}

class SharedBandwidthLimiter
{
    private readonly long _bytesPerSecond;
    private readonly object _lock = new();
    private DateTime _nextAvailableTime = DateTime.UtcNow;

    public SharedBandwidthLimiter(long bytesPerSecond)
    {
        _bytesPerSecond = bytesPerSecond;
    }

    public async Task WaitAsync(int bytes)
    {
        if (bytes <= 0)
            return;

        TimeSpan delay;

        lock (_lock)
        {
            var now = DateTime.UtcNow;
            if (_nextAvailableTime < now)
                _nextAvailableTime = now;

            var transferTime = TimeSpan.FromSeconds((double)bytes / _bytesPerSecond);
            var startTime = _nextAvailableTime;
            _nextAvailableTime = startTime + transferTime;

            delay = startTime > now ? startTime - now : TimeSpan.Zero;
        }

        if (delay > TimeSpan.Zero)
            await Task.Delay(delay);
    }
}

class ThrottledReadStream : Stream
{
    private readonly Stream _inner;
    private readonly SharedBandwidthLimiter _limiter;

    public ThrottledReadStream(Stream inner, SharedBandwidthLimiter limiter)
    {
        _inner = inner;
        _limiter = limiter;
    }

    public override bool CanRead => _inner.CanRead;
    public override bool CanSeek => _inner.CanSeek;
    public override bool CanWrite => false;
    public override long Length => _inner.Length;

    public override long Position
    {
        get => _inner.Position;
        set => _inner.Position = value;
    }

    public override void Flush() => _inner.Flush();

    public override Task FlushAsync(CancellationToken cancellationToken) =>
        _inner.FlushAsync(cancellationToken);

    public override int Read(byte[] buffer, int offset, int count)
    {
        var bytesRead = _inner.Read(buffer, offset, count);
        if (bytesRead > 0)
            _limiter.WaitAsync(bytesRead).GetAwaiter().GetResult();
        return bytesRead;
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        var bytesRead = await _inner.ReadAsync(buffer, cancellationToken);
        if (bytesRead > 0)
            await _limiter.WaitAsync(bytesRead);
        return bytesRead;
    }

    public override long Seek(long offset, SeekOrigin origin) => _inner.Seek(offset, origin);
    public override void SetLength(long value) => _inner.SetLength(value);
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    protected override void Dispose(bool disposing)
    {
        if (disposing)
            _inner.Dispose();
        base.Dispose(disposing);
    }
}
